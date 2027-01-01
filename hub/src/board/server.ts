import { householdName } from "../chat/names.ts";
import { NO_SERVER_LIMIT, boundedBody, tooLarge } from "./body.ts";
import { FileChannel, fileSockets } from "../workers/transfer.ts";
import { keepGaps, flushGaps } from "../text/gaps.ts";
import { personServer } from "../chat/servers.ts";
import { asJob, endLeft, stopAsked } from "../chat/jobs.ts";
import { clearReturn, publishReturn } from "../tools/return-address.ts";
import { askEngineInstall, inspectEngines } from "../engines/install.ts";
import { engineOfferData, offersHtml, type EngineConfirmation } from "./engine-install.ts";
import { backupJob } from "../backup/loop.ts";
import { within } from "../backup/programs.ts";
import type { Server, ServerWebSocket, SQL } from "bun";
import type { Clock } from "../clock.ts";
import { runCheck, type CheckResult } from "../check.ts";
import { HubError } from "../errors.ts";
import { linkFree, machineLogin, type Home } from "../home.ts";
import { listening, widerParts, type Listening } from "../listen.ts";
import type { Log } from "../log.ts";
import type { Machine } from "../prerequisites.ts";
import { addPreset, editPreset, setRoom, findPreset, modelsOf, presetId, presetName, presetProblem, removePreset, withoutPreset, setHousehold, setHouseholdMachine, setLines, setLogin, setPerson, setHarvest, setTool, type Agents, type Changed, type Preset } from "../engines/presets.ts";
import { effortUnlisted } from "../engines/efforts.ts";
import { openRouterModels, type ListedModel } from "../engines/openrouter.ts";
import { cannotLeave, followDefaults, followPreset, leavePreset, switchChats } from "../chat/switch-chats.ts";
import { readSettings, saveAgents, saveSettings, SETTING_KEYS, SETTINGS, underSettingsLock, type SettingKey } from "../settings/settings.ts";
import { answers, connect } from "../store/postgres.ts";
import { gapCount, history, HISTORY_PAGE, lastCheck, machineReports, markSeen, raiseWarning, warnings, warningKey, type Said, type Warning, type WarningSaid } from "../store/store.ts";
import type { Tailscale } from "../tailscale.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { asset, esc, refused, t, type Page } from "./html.ts";
import { lineTypes, QUIET, QUIET_EXAMPLE, urgentLines } from "../chat/posts.ts";
import { downloadsOf } from "../voice/media.ts";
import { attachmentFile, attachmentResponse, attachmentsOf } from "./attachments.ts";
import { heldMessages } from "../messages/messages.ts";
import { chatButtons, chatData, chatHeadPresses, chatHistory, chatPress as chatAction, chatsData, chatSetupSection, chatsPage, costOf, costWords, spendSince, stopFromBoard, stopTurns } from "./chats.ts";
import { workerData, workerPage, workersData, workersPage } from "./workers.ts";
import { stopWorker } from "../workers/workers.ts";
import { finishCouncil, stopCouncil } from "../councils/councils.ts";
import { setCouncils } from "../councils/board.ts";
import { FILE_HEADERS, workerFileIn, workerFileOut } from "../workers/files.ts";
import { chatPage, dashboardsPage, emptyPage, emptyPageWith, notFoundPage, statusPage, type ChatView, type StatusData } from "./pages.ts";
import { flowOf, placeOf, settingsPage, tabOfForm } from "./settings/shell.ts";
import { composeTyped, refusedSetting } from "./settings/fields.ts";
import { generatedName, typedName, COMBOS } from "./settings/agents.ts";
import { LIMITS, TABS, type PersonRow, type SettingsView, type Tab } from "./settings/view.ts";
import { AFTER_ANSWER, DETAILS, machineSlots } from "../settings/settings.ts";
import { inTouch } from "../chat/cards.ts";
import { machineCards, machinePress, machinesSection, personPress, renamePress, storedMachineCards, type Pressed } from "./machines.ts";
import { slotsData, slotsPart } from "./slots.ts";
import { askToJoin, expirePendingJoins, joinState } from "../machines/join.ts";
import { keyHash } from "../machines/machines.ts";
import { joinedTo } from "../machines/joined.ts";
import { fileFor } from "../machines/files.ts";
import type { VaultCopies } from "../machines/vault-copies.ts";
import { machineShown, syncedCopies } from "../sync/copies.ts";
import { dayWords, daysOf, loginOf, machinesOf, notesOf, providerPage, providerPress, providerStays, providersOf, providersSection, usageOf } from "../logins/board.ts";
import { codeFor } from "../logins/command.ts";
import { filesCaller, filesEndpoint, filesRoute, forgetAnswers, gitEndpoint, sweepGitFiles } from "../sync/serve.ts";
import { askSyncNow } from "../sync/requests.ts";
import { recoveryProof, keysFor, keysOf } from "../backup/keys.ts";
import { readingFor, rejoinFor } from "../backup/restore.ts";
import { yandexLink } from "../backup/destinations.ts";
import { logsPage, readLog } from "./logs.ts";
import { backupData, backupPage, backupPress, type BackupBoard, type Pressed as BackupPressed } from "../backup/board.ts";
import type { BackupDeps } from "../backup/copy.ts";
import { runInstall, type Runner } from "../runner.ts";
import { said as sayOf } from "../text/said.ts";
import { PLUGIN_PRESS, pluginsData, pluginsHtml, pluginStatus, pressPlugin, type PluginPressed } from "../plugins/board.ts";
import { chatToolsSection, httpsWords, personTools, resultPage, toolCallback, toolNoteHtml, toolPress, toolResult, toolRowOf, type ToolSaid } from "../tools/board.ts";
import { retireUnbound, signInFor, tokenFor, toolsOf } from "../tools/logins.ts";
import { changeRules, rulesBody, type RulesOutcome } from "../zone/board.ts";
import { personInstructions, instructionPeople, instructionStays, instructionsData, pressInstructions, type InstructionDraft } from "../instructions/board.ts";
import { currentRules } from "../zone/rules.ts";
import { pressFix } from "../repair/fix.ts";
import { allFrames, frame, FRAMED, grafanaUp, messageLink, newVersionQuestions } from "../grafana/board.ts";
import { searchMessages, searchPage } from "./search.ts";
import { voiceReady } from "../voice/recognizer.ts";
import { answerNewVersion, apiOf, grafanaAt, grafanaUrl, installGrafana, type GrafanaDeps } from "../grafana/grafana.ts";
import { dockerStartup } from "../grafana/startup.ts";
import { DOCKER_INSTALL, DOCKER_NAME, DOCKER_START } from "../grafana/docker.ts";
import { installCommandRefusal, shown as shownCommand } from "../install-command.ts";
import { shownTime } from "../chat/turns.ts";
import { secretPress, secretStays, secretsBody, secretsData, type SecretsView } from "../secrets/board.ts";
import { entries } from "../secrets/list.ts";
import { kindOf } from "../secrets/store.ts";
import { handOut } from "../secrets/handover.ts";
import * as api from "./api/index.ts";

// The Board: the Hub's web page, served with Bun.serve on the machine's Tailscale address and the machine itself only
// (BD01 IH20), on port 1337 unless the settings name another (BD02), with no sign-in (X30). A request under another
// host name, or a press another website sent, gets "not found" and changes nothing (BD03). It runs the check by itself
// every Check every minutes (BD18), and when Status opens on an older check than Fresh check after (BD44).

export interface BoardDeps {
  fileIO?: import("../workers/transfer.ts").FileIO;
  home: Home;
  tailscale: Tailscale;
  clock: Clock;
  machine: string;
  log: Log;
  /** The models OpenRouter lists, the real list unless a test hands a fake (EN26 VN20). */
  models?: () => Promise<ListedModel[]>;
  /** Where this machine's programs are, for the check's look at the engine programs (IH16). */
  programs: Machine;
  /** The machines' vault copies, which Retire machine waits for (IH30): the sync's own unless a test hands a fake. */
  vaultCopies?: VaultCopies;
  /** What installs the backup's tools at its setup (BK20), and Docker after its Install button (GF01). */
  runner?: Runner;
  /** The system the Board runs on, which names Docker's installer: this one unless a test hands another. */
  platform?: NodeJS.Platform;
  /** Grafana's API, the real one unless a test hands a fake (GF22). */
  grafana?: Pick<GrafanaDeps, "api" | "portFree">;
}

export interface Board {
  addresses: string[];
  port: number;
  /** The Board's address on the machine itself. */
  url: string;
  /** Waits for a scheduled tick that is deciding, and for the check now running, if any. */
  pending(): Promise<void>;
  /** Whether a check is running. */
  checking(): boolean;
  stop(): Promise<void>;
}

/**
 * Where the database listens, for the Board's start. A database that is stopped listens where its files say at its next
 * start; one that runs, or may run, and cannot be asked is refused rather than judged by its files (IH20).
 */
async function inspect(deps: BoardDeps, tailscale: string): Promise<Listening> {
  let sql: SQL | null = null;
  try {
    sql = connect(deps.home, machineLogin(deps.machine), undefined, 1);
    const a = await answers(sql);
    if (a.ok || a.why === "notRunning") return await listening(deps.home, tailscale, a.ok ? sql : null);
  } catch { /* no login to ask with, or the answer failed: refused below */ } finally { await sql?.close({ timeout: 0 }).catch(() => {}); }
  throw new HubError("DATABASE_UNINSPECTED", line("refuseUninspected"));
}

/** Refuses to start the Hub when Tailscale is not up or the Board or the database would listen wider (IH20). */
async function refuseWide(deps: BoardDeps): Promise<{ wanted: string[]; tailscale: string }> {
  const tailscale = await deps.tailscale.address();
  if (tailscale === null) throw new HubError("TAILSCALE_DOWN", line("refuseTailscale"));
  const l = await inspect(deps, tailscale);
  const wide = widerParts(l, tailscale);
  if (wide.board.length) throw new HubError("LISTENS_WIDE", line("refuseWide", { part: line("partBoard"), addresses: wide.board.join(", ") }));
  if (wide.database.length) throw new HubError("LISTENS_WIDE", line("refuseWide", { part: line("partDatabase"), addresses: wide.database.join(", ") }));
  return { wanted: l.board, tailscale };
}

/**
 * Opens one of the Board's servers only on an address named outright and allowed: the Tailscale address or the machine
 * itself. A missing name would bind every address, so it is refused here, before anything is bound (BD01).
 */
export function bindOnly<T>(hostname: string | undefined, allowed: string[], open: (hostname: string) => T): T {
  if (!hostname || !allowed.includes(hostname)) throw new HubError("LISTENS_WIDE", line("refuseWide", { part: line("partBoard"), addresses: hostname || line("everyAddress") }));
  return open(hostname);
}

/** A preset as the Board's add form gives it: only the parts typed, so an empty field is no part. */
function presetOfForm(text: (name: string) => string, all: (name: string) => string[] = () => []): Partial<Preset> {
  const p: Record<string, unknown> = {};
  for (const k of ["engine", "model", "provider", "effort", "pays", "key", "description"]) if (text(k)) p[k] = text(k);
  // Another model typed beside the list wins over the list (EN06).
  if (text("model-other")) p.model = text("model-other");
  // A plan preset's three lines (LG14), kept as typed when they are no whole number, and refused as such.
  for (const k of ["background", "notice", "hold"]) if (text(k)) p[k] = /^\d+$/.test(text(k)) ? Number(text(k)) : text(k);
  // Boxes of models post one value each, after an empty marker; an older form typed them with commas.
  const models = [...all("models"), ...text("models").split(",")].map((m) => m.trim()).filter(Boolean);
  if (models.length) p.models = [...new Set(models)];
  // Room is a number of tokens; what is typed that is no whole number is kept as typed, and refused as no room.
  const room = text("room").replace(/[\s,_]/g, "");
  if (room) p.room = /^\d+$/.test(room) ? Number(room) : (room as unknown as number);
  return p as Partial<Preset>;
}

export async function startBoard(deps: BoardDeps): Promise<Board> {
  const { home, clock, machine, log } = deps;
  const models = deps.models ?? openRouterModels;
  // Only the main machine serves the Board (IH10).
  if (joinedTo(home)) throw new HubError("NOT_MAIN", line("boardOnAdded"));
  // What a stopped Board's git requests left on disk, a push's body or a fetch's answer; nothing else removes it (BD03).
  sweepGitFiles(home);
  /**
   * A store read on a connection of its own, closed after; undefined when the database does not answer, which a page
   * says instead of guessing (X19). A connection kept idle across a restart of the database waits forever on its next
   * query, so none is kept.
   */
  const read = async <T>(f: (sql: SQL) => Promise<T>): Promise<T | undefined> => {
    let sql: SQL | null = null;
    try {
      sql = connect(home, machineLogin(machine), undefined, 1);
      return await f(sql);
    } catch { return undefined; } finally { await sql?.close({ timeout: 0 }).catch(() => {}); }
  };

  const { wanted, tailscale } = await refuseWide(deps);
  const port = readSettings(home.settings).settings.port;
  let httpsOrigin: string | null = null;
  let tlsServer: Server<FileChannel> | null = null;
  let servedCertificate = "";
  const fileOwners = new Map<FileChannel, Server<FileChannel>>();
  const fileWork = new Set<Promise<unknown>>();
  const trackFile = (work: Promise<unknown>) => { fileWork.add(work); void work.finally(() => fileWork.delete(work)); };
  const websocket = { ...fileSockets, close(ws: ServerWebSocket<FileChannel>, code: number, reason: string) {
    fileOwners.delete(ws.data); fileSockets.close!(ws, code, reason);
  } };
  const stopServer = async (server: Server<FileChannel>) => {
    for (const [channel, owner] of fileOwners) if (owner === server) channel.close();
    // Bun 1.3.14 counts server-closed sockets after their close callbacks. Its stop promise then never settles.
    // The callbacks and owned tasks, rather than that counter, prove the file work has ended.
    void server.stop(true);
    while (server.pendingRequests || [...fileOwners.values()].includes(server)) await Bun.sleep(5);
  };
  const stopTls = async () => { if (tlsServer) await stopServer(tlsServer); tlsServer = null; };
  const httpsStop = new AbortController();
  let httpsWork: Promise<void> | null = null;
  let httpsCheckedAt = 0;

  const checkStop = new AbortController();
  let running: Promise<CheckResult> | null = null;
  let ticking: Promise<void> | null = null;
  let last: CheckResult | null = null;
  /** When the last check this Board ran that finished ended. */
  let lastFinished: Date | null = null;
  let addresses: string[] = [];
  const startCheck = () => {
    running ??= (async () => {
      try {
        const check = (signal: AbortSignal) => runCheck({ home, tailscale: deps.tailscale, clock, machine, log, board: () => addresses, programs: deps.programs, signal });
        let done: CheckResult | undefined, admitted = false;
        const checked = await read(async sql => {
          const stop = new AbortController();
          const signal = AbortSignal.any([checkStop.signal, stop.signal]);
          return await asJob(sql, { chat: null, kind: "engine-check", label: line("checkingNow"), machine, at: clock.now(), holder: "board" }, stop,
            async () => { admitted = true; return (done = await check(signal)); }, () => clock.now());
        });
        // A store that does not answer cannot admit the check, and the check records nothing then: it runs unadmitted,
        // so Status still says the database does not answer and the outage start is noted (X19 BD21).
        if (checked === undefined && !admitted) done = await check(checkStop.signal);
        last = done ?? { startedAt: clock.now(), endedAt: clock.now(), findings: [], engineFindings: [], recorded: false, finished: false, rightsPassed: false };
        if (last.finished) lastFinished = last.endedAt;
      } catch {
        last = { startedAt: clock.now(), endedAt: clock.now(), findings: [], engineFindings: [], recorded: false, finished: false, rightsPassed: false };
      } finally {
        running = null;
      }
      return last;
    })();
    return running;
  };
  /**
   * When the last check ended: read from the store each time, so a check the CLI ran counts (BD16 BD44). While the
   * store cannot be read, the last check this Board ran stands in.
   */
  const lastEnded = async (): Promise<{ at: Date | null; stored: Date | null | undefined }> => {
    const stored = await read((q) => lastCheck(q, machine));
    const local = lastFinished;
    if (stored === undefined) return { at: local, stored };
    return { at: stored && local && local > stored ? local : stored ?? local, stored };
  };
  const olderThan = (at: Date | null, minutes: number) => at === null || clock.now().getTime() - at.getTime() >= minutes * 60_000;

  // Grafana as the last look found it: framed and linked only while it is there and answers (GF09).
  let up: ReturnType<typeof grafanaAt> = null;
  const lookUp = async () => { up = (await read((q) => grafanaUp(q, home))) ?? null; };
  const pageOf = (): Page => {
    const s = readSettings(home.settings).settings;
    return { zone: s.timeZone, gaps: [], dashboards: s.dashboards !== null || up !== null };
  };
  const respond = (body: string, status = 200) =>
    new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY" } });
  const html = async (body: string, page: Page, status = 200) => {
    keepGaps(home, page.gaps, log);
    await read((q) => flushGaps(home, q));
    return respond(body, status);
  };
  /**
   * An API answer, its gap lines counted as a page's are (X03). A program's read again shows again what it already
   * shows, so it counts nothing, as a person's look at a page left open counts nothing more.
   */
  const json = async (answer: api.Answer, page: Page) => {
    if (!api.apiCall.getStore()?.refresh) {
      keepGaps(home, page.gaps, log);
      await read((q) => flushGaps(home, q));
    }
    return api.answerOf(answer);
  };
  const missing = async (path?: string) => {
    if (api.apiCall.getStore()) return api.errorAnswer("missing");
    const page = pageOf(); return html(notFoundPage(page, path), page, 404);
  };
  const grafanaDepsOf = (q: SQL): GrafanaDeps => ({ home, sql: q, clock, machine, programs: deps.programs, tailscale: deps.tailscale, ...deps.grafana });

  /**
   * The warnings Status shows. While the database does not answer, the check's findings cannot be stored: Status shows
   * them as the check found them, until the store holds a newer check, run here or anywhere, whose warnings are the
   * current ones (X19).
   */
  const shownWarnings = (stored: Date | null | undefined, list: Warning[]): Warning[] => {
    const shown = [...list];
    if (last && !last.recorded && !(stored && stored > last.endedAt)) {
      const keys = new Set(shown.map((w) => w.key));
      for (const f of last.findings) {
        const key = warningKey(machine, f.kind, f.subject);
        if (!keys.has(key)) shown.push({ ...f, key, machine, raisedAt: last.endedAt, checkedAt: last.endedAt });
      }
    }
    return shown;
  };
  /** What Status showed last, which Check again answers with, so the press waits on nothing (BD17). */
  let held: Omit<StatusData, "now" | "running" | "failed" | "pressed"> | null = null;
  const status = async (notice?: Line, cursor?: string | null, done = false) => {
    const [stamp, id] = (cursor ?? "").split("~");
    const before = stamp && id && /^\d+$/.test(id) && Number.isSafeInteger(Number(id)) && Number.isFinite(Date.parse(stamp)) ? { at: stamp, id: Number(id) } : null;
    const current = readSettings(home.settings);
    const settings = current.settings;
    const { at: checked, stored } = await lastEnded();
    // A program's read again starts nothing; opening Status does (BD44 BD65).
    if (!running && !api.apiCall.getStore()?.refresh && olderThan(checked, settings.freshCheckAfter)) startCheck();
    const page = pageOf();
    // A page of older history reads itself again where it is, not back at the newest (BD17).
    if (before) page.refreshTo = `/?history=${encodeURIComponent(cursor!)}`;
    // One connection for the whole page: everything it shows from the store, or nothing when the store does not answer.
    const store = await read(async (q) => {
      if (!api.apiCall.getStore()?.refresh) await flushGaps(home, q);
      const since = spendSince(clock.now(), settings.spendPeriod);
      const chats = await q`select id, name from chats order by id` as { id: number; name: string }[];
      const costs = [];
      for (const c of chats) { const cost = await costOf(q, c.id, since); costs.push({ id: c.id, chat: c.name, words: costWords(page, cost), sum: cost.sum, plan: cost.plan }); }
      const cutOff = await q`select distinct c.id, c.name from questions k join chats c on c.id = k.chat where k.kind = 'cut-off' and k.state = 'open' order by c.id` as { id: number; name: string }[];
      const providers = await providersSection(q, page, readSettings(home.settings), machine, clock.now());
      // Each failed backup action's Retry, named by the warning it belongs to, as the Backup page names it (BK21).
      const retries = Object.fromEntries((await q`select machine, work, attempt, case when action = '' then work else work || ':' || action end as subject from backup_work where attempt is not null` as { machine: string; work: string; attempt: string; subject: string }[])
        .map((r) => [`${r.machine}/backup-failed:${r.subject}`, { machine: r.machine, work: r.work, attempt: r.attempt }]));
      const reports = await machineReports(q);
      const touch: Record<string, boolean> = {};
      for (const r of reports) touch[r.machine] = await inTouch(q, r.machine, machine, clock.now());
      // The questions waiting for a yes, as the summary lists them, and each provider's use as values (BD69).
      const asked = api.askItems(page, await storedMachineCards(q, clock.now(), settings.goneAfter), up ? await api.grafanaAsks(q) : [], clock.now());
      const usage = api.apiCall.getStore() ? await usageOf(q, current, clock.now()) : undefined;
      return { warnings: await warnings(q), plugins: await pluginStatus(q, home.settings, page), reports, history: await history(q, clock.now(), before, settings.logLevel), gaps: await gapCount(q), costs, cutOff, providers, retries, touch, asked, usage };
    });
    const shown = shownWarnings(stored, store?.warnings ?? []);
    // Each answer is drawn from its own read: another look at Status while this one waits on Grafana changes only `held`.
    const view = held = {
      lastChecked: checked, warnings: shown, warningsUnread: store === undefined,
      reports: store?.reports, history: store?.history.slice(0, HISTORY_PAGE), historyNext: store && store.history.length > HISTORY_PAGE ? `${store.history[HISTORY_PAGE - 1]!.stamp}~${store.history[HISTORY_PAGE - 1]!.id}` : undefined, ...(store ? { plugins: store.plugins, costs: store.costs, cutOff: store.cutOff, providers: store.providers, retries: store.retries, inTouch: store.touch } : {}),
      maxWorking: Object.fromEntries((store?.reports ?? []).map((r) => [r.machine, machineSlots(current, r.machine).maxWorking])), period: line("periodDays", { days: settings.spendPeriod }),
      freshMinutes: settings.freshCheckAfter, gapsBefore: store?.gaps, settingsVersion: current.version,
    };
    if (api.apiCall.getStore()) {
      return json({ type: "page", page: api.statusView(page, { ...view, now: clock.now(), running: running !== null, failed: last !== null && !last.finished && !(stored && stored > last.endedAt), pressed: false, ...(notice ? { notice, done } : {}) }, readSettings(home.settings).agents, store?.asked ?? [], store?.usage) }, page);
    }
    // Grafana's Today framed, and the new versions of changed dashboards asked once, beside the warnings (GF09 GF22).
    const at = up;
    const asks = at ? (await read((q) => newVersionQuestions(q, page))) ?? "" : "";
    if (at) page.charts = frame(page, at, FRAMED.status);
    // Grafana's questions are drawn by the page as Grafana words them; the others from the same items as the API's.
    const askItems = (store?.asked ?? []).filter((a) => !a.id.startsWith("grafana:"));
    return html(statusPage(page, { ...view, asks, askItems, now: clock.now(), running: running !== null, failed: last !== null && !last.finished && !(stored && stored > last.endedAt), pressed: false, ...(notice ? { notice, done } : {}) }), page);
  };
  /** Check again: the check starts in the background and the answer is drawn from what the Board holds, reading nothing. */
  const pressed = () => {
    startCheck();
    const page = pageOf();
    const settings = readSettings(home.settings).settings;
    const data: StatusData = {
      ...(held ?? { lastChecked: lastFinished, warningsUnread: false, freshMinutes: settings.freshCheckAfter, topOnly: true }),
      now: clock.now(), running: true, failed: false, pressed: true,
    };
    const body = api.apiCall.getStore() ? null : statusPage(page, data);
    if (body === null) {
      const answer = api.answerOf({ type: "page", page: api.statusView(page, data, readSettings(home.settings).agents, []) });
      keepGaps(home, page.gaps, log);
      void read((q) => flushGaps(home, q));
      return answer;
    }
    keepGaps(home, page.gaps, log);
    void read((q) => flushGaps(home, q));
    return respond(body);
  };

  // The schedule: each minute, a check starts when the last one is as old as Check every, read at that minute (BD14 BD18).
  const stopTimer = clock.every(60_000, () => {
    // A fetch's answer gives its room on the disk back once it is older than Longest run, with or without a later git
    // request, and whether the database answers or not (BD03 SR16).
    try { forgetAnswers(home, clock, () => readSettings(home.settings).settings.longestRun); } catch { /* tried again next minute */ }
    if (ticking) return;
    ticking = (async () => {
      try {
        await read(async (q) => {
          const stops: Promise<unknown>[] = [];
          await stopAsked(q, machine, () => clock.now(), async () => {}, work => { stops.push(work); }, "board");
          await Promise.allSettled(stops);
          await expirePendingJoins(q, clock.now());
        });
        if (!running && olderThan((await lastEnded()).at, readSettings(home.settings).settings.checkEvery)) startCheck();
      } finally { ticking = null; }
    })();
  });

  // Settings renders the last observation while a changed setup is checked beside the request.
  // One probe per setup, including failures to read a version: refreshing cannot keep starting a hung program.
  const engineStop = new AbortController();
  let engineReading: Promise<unknown> | null = null;
  let engineSettings = "";
  /** The presses of Settings' Agents tab the API has, each answered with the tab (MA24). */
  const AGENTS_PRESSES = new Set(["/presets/edit", "/presets/remove", "/presets/household", "/presets/machine", "/presets/add", "/engine-install"]);
  /** What a press on a part of Settings that the store draws did: a secret's, a tool's, an instruction's, the rules'. */
  interface PartPress { secrets?: SecretsView; toolNote?: string; toolSaid?: ToolSaid; instructions?: { notice?: Line; draft?: InstructionDraft }; rules?: RulesOutcome; plugins?: PluginPressed; /** The list a plugin's settings show. */ list?: string }
  const settingsView = async (extra: Partial<SettingsView> = {}, pressed: Pressed = null, confirm?: EngineConfirmation, part: PartPress = {}) => {
    // The API has Settings' Machines, Agents, Chats, Household, Keys and logins and People tabs; a press
    // answered with another tab is answered with its line (MA24).
    if (api.apiCall.getStore()) {
      if (extra.tab === "machines" || extra.press?.action.startsWith("/machines/")) return await machinesData(extra, pressed);
      if (extra.tab === "plugins") {
        // A program keeps what was typed itself and gets what is stored, so it can tell the two apart.
        const page = pageOf();
        const rows = await read((q) => pluginsData({ sql: q, home, clock, machine, log }, page, part.plugins && { ...part.plugins, typed: undefined }));
        return json({ type: "page", page: { ...api.pluginsView(page, rows), ...(part.plugins ? { notice: api.noticeOf(part.plugins.notice, part.plugins.refused === true) } : {}) } }, page);
      }
      const formTab = api.FORM_TABS.find((tab) => tab === extra.tab);
      if (formTab) return await settingsData(formTab, extra);
      const at = placeOf({ ...readSettings(home.settings), ...extra } as SettingsView).tab;
      if (extra.tab !== "agents" && !AGENTS_PRESSES.has(extra.press?.action ?? "") && at !== "keys" && at !== "people") return api.answerOf({ type: "said", notice: api.noticeOf(extra.notice ?? "", !!extra.stale || refused(extra.notice ?? "")) });
    }
    const r = readSettings(home.settings);
    const page = pageOf();
    // The people, each with the app they write from, their Discord server and the setups their open chats run on.
    const people = await read(async (q) => {
      const rows = await q`select p.id, p.name, p.quiet, p.important, p.zone_join, p.ack_limit, p.start_limit, p.step_limit, p.delivery_limit, p.transcribe_limit,
        (select a.platform from accounts a where a.person = p.id order by a.platform limit 1) as app from people p order by p.id` as PersonRow[];
      const chats = await q`select person, preset, preset_follows from chats where state in ('open', 'making')` as { person: number; preset: string | null; preset_follows: boolean | null }[];
      for (const person of rows) {
        const own = r.agents.people[String(person.id)]?.preset;
        person.chats = chats.filter((c) => Number(c.person) === Number(person.id)).map((c) => ({ preset: c.preset ?? own ?? r.agents.household ?? null, follows: !!c.preset_follows }));
        const server = await personServer(q, person.id);
        if (server) person.server_name = (await q`select name from discord_servers where id = ${server}` as { name: string }[])[0]?.name ?? null;
      }
      return rows;
    });
    const cards = await read((q) => machineCards(q, clock.now(), r.settings.goneAfter));
    const joined = cards?.filter((c) => c.row.state === "joined");
    // The engines are read again only where their state shows: Agents, Machines and the index's rail, never for a person's tool press.
    const showsEngines = extra.index || extra.tab === undefined || extra.tab === "agents" || extra.tab === "machines";
    // A program's read again starts no engine check (BD65).
    if (showsEngines && !api.apiCall.getStore()?.refresh && !engineStop.signal.aborted && !engineReading && engineSettings !== r.version) {
      engineReading = read(async (sql) => {
        const stop = new AbortController();
        const signal = AbortSignal.any([engineStop.signal, stop.signal]);
        await asJob(sql, { chat: null, kind: "engine-check", label: line("checkingNow"), machine, at: clock.now(), holder: "board" }, stop, async () => {
          await inspectEngines({ ...deps, sql, signal });
          if (!signal.aborted) engineSettings = r.version;
        }, () => clock.now());
      }).finally(() => { engineReading = null; });
    }
    // The keys the household holds and how many secrets wait for a value, which the rail and the add form need on every tab.
    const keys = await read(async (q) => {
      const list = await entries(q, home, r, machine);
      const set: Record<string, Date | null> = {};
      for (const e of list) if (kindOf(e.name) === "key") set[e.name.slice("keys/".length)] = e.setAt;
      return { unset: list.filter((e) => e.setAt === null).length, set };
    });
    const engineProblems = await read(async (q) => Object.fromEntries((await q`select e.engine, count(*)::int as n from machines m join engine_programs e on e.machine = m.machine
      where m.state = 'joined' and (e.problem is not null or e.installing = 'failed') group by e.engine` as { engine: string; n: number }[]).map((x) => [x.engine, x.n])));
    const base: SettingsView = { settings: r.settings, agents: r.agents, version: r.version, copy: r.copy, people,
      machines: joined?.map((c) => ({ machine: c.row.machine, name: c.row.name })), ...extra };
    const place = placeOf(base);
    const sub = base.press ? place.sub : extra.sub;
    if (api.apiCall.getStore() && (place.tab === "keys" || place.tab === "people")) return await setupData(page, { ...base, ...(sub !== undefined ? { sub } : {}) }, part);
    // Each tab reads only what it draws.
    const panes: NonNullable<SettingsView["panes"]> = { keysUnset: keys?.unset, keysSet: keys?.set, ...(engineProblems ? { engineProblems } : {}),
      machinesNeed: cards?.some((c) => c.row.state === "asking" || c.available !== undefined || c.update?.state === "failed") ?? false };
    if (place.tab === "agents") {
      const offers = await read(sql => engineOfferData(sql, [...new Set(r.agents.presets.map(p => p.engine))], confirm));
      // A household setup may run on any machine: the lists of the engine versions its machines run, never another's, as
      // `householdVersions` reads them (EN25).
      base.efforts = await read(async sql => await sql`with v as (select e.engine, e.version from machines m join engine_programs e on e.machine = m.machine
                                                                 where m.state = 'joined' and e.version is not null)
        select distinct l.engine, l.model, jsonb_array_elements_text(l.efforts) as effort from model_efforts l
        where l.version in (select v.version from v where v.engine = l.engine) or (l.version = '' and not exists (select 1 from v where v.engine = l.engine))
        order by l.engine, l.model, effort` as { engine: string; model: string; effort: string }[]);
      base.ranModels = await read(async sql => await sql`select distinct engine, model from model_efforts order by engine, model` as { engine: string; model: string }[]);
      // The page never waits long on another company's list: without it a model is typed.
      if (r.agents.presets.some((p) => p.provider === "openrouter") || place.sub?.endsWith("-key") || api.apiCall.getStore()) base.listedModels = await Promise.race([models(), Bun.sleep(3_000).then(() => [])]);
      if (api.apiCall.getStore()) {
        const v = { ...base, panes };
        const said = extra.notice;
        return json({ type: "page", page: { ...api.agentsView(page, v, offers ?? {}, extra.landed),
          ...(said ? { notice: api.noticeOf(said, !!extra.stale || refused(said) || extra.presetDraft !== undefined) } : {}) } }, page);
      }
      if (offers) base.engineOffers = offersHtml(page, offers);
    }
    if (place.tab === "chats" || place.tab === "household") Object.assign(base, formReads());
    if (place.tab === "machines") {
      // Each machine's working chats on its card (SL10 SL28).
      const slots = await read(async (q) => new Map(await Promise.all((joined ?? [])
        .map(async (c) => [c.row.machine, await slotsPart(q, page, r, c.row.machine, c.row.name, clock.now(), pressed?.kept)] as [string, string]))));
      panes.machines = machinesSection(page, cards, pressed?.preview, slots);
    }
    if (place.tab === "keys") {
      const body = await read((q) => secretsBody(q, page, home, r, machine, part.secrets ?? {}));
      if (body) panes.keys = body.html;
    }
    const person = place.tab === "people" && sub && /^\d+$/.test(sub) ? people?.find((p) => String(p.id) === sub) : undefined;
    // A person gone since the page was opened: a press answers on the list, with what was typed kept there; an address is not found.
    if (place.tab === "people" && sub && sub !== "new" && people && !person && !base.press) return missing();
    if (person) {
      panes.tools = (await read((q) => personTools(q, page, r, home, person.id, person.name))) ?? "";
      const chats = (await read((q) => instructionPeople(q)))?.find((p) => p.id === person.id);
      if (chats) panes.instructions = personInstructions(page, home, chats, part.instructions?.notice, part.instructions?.draft);
      if (part.toolNote) panes.tools = `<div class="note" role="status"><p>${part.toolNote}</p></div>` + panes.tools;
    } else if (place.tab === "people" && !sub && part.toolNote) panes.note = `<div class="note" role="status"><p>${part.toolNote}</p></div>`;
    if (place.tab === "plugins") {
      const rows = await read((q) => pluginsData({ sql: q, home, clock, machine, log }, page, part.plugins));
      if (rows) panes.plugins = pluginsHtml(page, { plugins: rows }, rows.some((p) => p.id === sub) ? sub : undefined, part.plugins, part.list);
    }
    if (place.tab === "household" && sub === "shared-notes") {
      const rules = part.rules ? null : await read((q) => currentRules(home, q));
      if (rules !== undefined) panes.rules = rulesBody(page, rules ?? null, part.rules);
    }
    return html(settingsPage(page, { ...base, ...(sub !== undefined ? { sub } : {}), panes }), page);
  };
  /**
   * Settings' Machines tab as data, with a press's line. A program's read again changes nothing: it reads the cards as
   * stored, a join request past its time among them, and starts no engine check (BD65).
   */
  const machinesData = async (extra: Partial<SettingsView>, pressed: Pressed) => {
    const r = readSettings(home.settings);
    const page = pageOf();
    const now = clock.now();
    const got = await read(async (q) => {
      const cards = api.apiCall.getStore()?.refresh ? await storedMachineCards(q, now, r.settings.goneAfter) : await machineCards(q, now, r.settings.goneAfter);
      const slots = new Map(await Promise.all(cards.filter((c) => c.row.state === "joined").map(async (c) => [c.row.machine, await slotsData(q, r, c.row.machine, now)] as const)));
      return { cards, slots };
    });
    const view = api.machinesView(page, r, got?.cards, got?.slots ?? new Map(), pressed);
    return json({ type: "page", page: { ...view, ...(extra.notice ? { notice: api.noticeOf(extra.notice, !!extra.stale || refused(extra.notice)) } : {}) } }, page);
  };
  /**
   * Keys and logins, People, a person's page or Add a person as data, with a press's line (SE12 BD49 BD60 LG38 PL06):
   * the same reads as the tabs' own, the pane the page would draw chosen as the page chooses it.
   */
  const setupData = async (page: Page, v: SettingsView, part: PartPress) => {
    const place = placeOf(v);
    const flow = flowOf(v, place);
    const answer = (view: api.View, said?: string, stays = false) => json({ type: "page", page: { ...view, ...(said ? { notice: api.noticeOf(said, stays) } : {}) } }, page);
    if (place.tab === "keys") {
      const got = await read((q) => secretsData(q, home, readSettings(home.settings), machine));
      const said = part.secrets?.notice ?? v.notice;
      const stays = part.secrets?.notice ? secretStays(got?.rows.map((d) => d.e) ?? [], part.secrets.notice) : flow.refused;
      return answer(api.keysView(page, v, got, part.secrets), said, stays);
    }
    const said = part.toolSaid?.said || part.instructions?.notice || v.notice;
    const stays = part.instructions?.notice ? instructionStays(home, Number(flow.sub), part.instructions.notice) : flow.refused || flow.warned || flow.invitation !== undefined || (said !== undefined && refused(said));
    if (flow.sub === "new") return answer(api.personAddView(page, v, flow.invitation), said, stays);
    const p = flow.sub ? v.people?.find((x) => String(x.id) === flow.sub) : undefined;
    if (!p) return answer(api.peopleView(page, v), said, stays);
    const r = readSettings(home.settings);
    const d = await read(async (q) => {
      const specs = toolsOf(r.agents).filter((s) => s.person === Number(p.id));
      const rows = [];
      for (const s of specs) rows.push(await toolRowOf(q, page, home, s));
      const chats = (await instructionPeople(q)).find((x) => x.id === Number(p.id));
      return { rows, https: httpsWords(page, home, specs), ...(chats ? { chats, instructions: instructionsData(home, chats) } : {}) };
    });
    if (d === undefined) return api.errorAnswer("unavailable");
    return answer(api.personView(page, v, p, d), said, stays);
  };
  /** A provider's page as data (LG10 LG20); undefined: the store did not answer, null: no such provider. */
  const providerData = async (id: string, sent?: number) => {
    const r = readSettings(home.settings);
    const p = providersOf(r.agents).find((x) => x.id === id);
    if (!p) return null;
    const page = pageOf();
    const got = await read(async (q) => {
      const now = clock.now();
      const usage = (await usageOf(q, r, now)).find((u) => u.id === id)?.usage ?? { kind: p.key ? "key" as const : "plan" as const };
      const logins = p.engine ? await Promise.all((await machinesOf(q, r.agents, p.engine)).map((m) => loginOf(q, page, machine, p, m, now, true, sent))) : [];
      return { p, usage, logins, notes: await notesOf(q, page, r, p, now), days: (await daysOf(q, page, p)).map((d) => ({ ...d, line: dayWords(page, d) })) };
    });
    return { page, view: api.providerView(page, id, got) };
  };
  /** What the Chats and Household tabs say beside the settings: what each recognizer misses, and where Dashboards opens by itself. */
  const formReads = (): Pick<SettingsView, "voice" | "charts"> => {
    const at = grafanaAt(home);
    return { voice: voiceReady(home, deps.programs), ...(at ? { charts: grafanaUrl(at) } : {}) };
  };
  /** Settings' Chats or Household tab as data, with a save's line, a refused value named by its setting (BD68). */
  const settingsData = async (tab: api.FormTab, extra: Partial<SettingsView>) => {
    const r = readSettings(home.settings);
    const page = pageOf();
    const v: SettingsView = { settings: r.settings, agents: r.agents, version: r.version, copy: r.copy, ...formReads(), ...extra };
    const said = api.savedLine(v);
    const bad = refusedSetting(v);
    return json({ type: "page", page: { ...api.settingsTabView(page, v, tab), ...(said ? { notice: api.noticeOf(said, !!extra.stale || refused(said), api.fieldOf(bad?.key, bad && v.typed?.[bad.key])) } : {}) } }, page);
  };
  /** Where on Settings a press returns to: its route, the person or machine it named, and the group whose Save it was. */
  const pressOf = (path: string, form: { get(name: string): unknown }) => {
    const text = (name: string) => { const v = form.get(name); return typeof v === "string" && v ? v : undefined; };
    return { action: path, person: text("person"), machine: text("machine"), group: text("at") ?? text("engine"), ...(text("from") ? { from: text("from") } : {}) };
  };
  /** The settings a form posted, its composite controls joined into the text each setting parses. */
  const typedOf = (form: { get(name: string): unknown }) => {
    const typed: Partial<Record<SettingKey, string>> = {};
    for (const key of SETTING_KEYS) {
      const v = form.get(key);
      if (typeof v === "string" && SETTINGS[key].where === "board") typed[key] = v;
    }
    return composeTyped(form, typed);
  };
  /** Every field of a refused form, a name posted more than once (boxes) kept one value per line, so it shows again as typed. */
  const draftOf = (path: string, form: { entries(): IterableIterator<[string, unknown]> }) => {
    const fields: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (k !== "version" && typeof v === "string") fields[k] = k in fields ? `${fields[k]}\n${v}` : v;
    return { action: path, fields };
  };

  /** A chat's page, from the store; not found for a chat that is not there. */
  const chatView = async (id: number, notice?: ReturnType<typeof line>, before: number | null = null) => {
    const r = readSettings(home.settings);
    const rows = await read(async (q) => ({ view: await q`select c.id, c.name, c.after_answer, c.detail from chats c where c.id = ${id}` as Pick<ChatView, "id" | "name" | "after_answer" | "detail">[], data: await chatData(q, id, before, r.settings, clock.now()) }))
      .then(async (got) => got?.data ? { ...got, data: { ...got.data, attachments: await read((q) => attachmentsOf(q, home, got.data!.history.map((m) => Number(m.id)))) ?? [] } } : got);
    if (rows === undefined) { if (api.apiCall.getStore()) return api.errorAnswer("unavailable"); const page = pageOf(); return html(emptyPage(page, "navChats", "storeUnreadable"), page); }
    if (!rows.view[0] || !rows.data) return missing();
    // The chat's downloads still being tried (VN35).
    const downloads = await read((q) => downloadsOf(q, id));
    const page = pageOf();
    const d = rows.data;
    // The state of the chat's tools that sign in or take a key, beside its MCP list (LG38).
    if (api.apiCall.getStore()) {
      const specs = toolsOf(r.agents).filter((s) => s.person === Number(d.chat.person));
      const toolRows = await read((q) => Promise.all(specs.map((s) => toolRowOf(q, page, home, s)))) ?? [];
      return json({ type: "page", page: api.chatView({ page, home, programs: deps.programs, agents: r.agents, settings: r.settings, data: d, notice, downloads, tools: toolRows, grafana: up }) }, page);
    }
    const tools = await read((q) => chatToolsSection(q, page, r, home, Number(d.chat.person))) ?? "";
    // Stop is offered for the same running turns it stops (BD59).
    const view: ChatView = { ...rows.view[0], running: d.running, ...(notice ? { notice } : {}), ...chatSetupSection(page, home, deps.programs, r.agents, r.settings, d), tools, agent: chatButtons(page, d), ...chatHistory(page, d), head: chatHeadPresses(page, d), ...(downloads ? { downloads } : {}) };
    const at = up;
    // Narrowed to the chat as the charts name it (GF07).
    if (at) page.charts = frame(page, at, FRAMED.chat, { chat: householdName(d.chat, d.chat.person_name) });
    return html(chatPage(page, view, r.settings), page);
  };

  /** A worker's own page, from the store (WK17). */
  const workerView = async (id: number, notice?: ReturnType<typeof line>) => {
    const w = await read((q) => workerData(q, id));
    const page = pageOf();
    if (w === undefined) return api.apiCall.getStore() ? api.errorAnswer("unavailable") : html(emptyPage(page, "navWorkers", "workersUnreadable"), page);
    if (w === null) return missing(`/workers/${id}`);
    if (api.apiCall.getStore()) {
      const view = api.workerView(page, w, readSettings(home.settings).agents);
      return json({ type: "page", page: { ...view, ...(notice ? { notice: api.noticeOf(notice, notice === line("jobStopNotSent") || notice === line("workersUnreadable")) } : {}) } }, page);
    }
    return html(workerPage(page, w, readSettings(home.settings).agents, notice), page);
  };

  /** A provider's page, from the store; not found for a provider the settings do not set up (LG10 LG20). */
  const providerView = async (id: string, notice?: string, sent?: number) => {
    if (api.apiCall.getStore()) {
      const got = await providerData(id, sent);
      if (!got) return missing();
      return json({ type: "page", page: { ...got.view, ...(notice ? { notice: api.noticeOf(notice, providerStays(notice)) } : {}) } }, got.page);
    }
    const page = pageOf();
    const at = up;
    // Spending narrowed to this provider, never the whole household's (GF09).
    const provider = providersOf(readSettings(home.settings).agents).find((x) => x.id === id)?.provider;
    if (at && provider) page.charts = frame(page, at, FRAMED.provider, { provider });
    const body = await read((q) => providerPage(q, page, readSettings(home.settings), machine, id, clock.now(), notice, sent));
    if (body === undefined) return html(emptyPage(page, "providersHeading", "storeUnreadable"), page);
    if (body === null) return missing();
    return html(body, page);
  };

  const own = (host: string | null): boolean => {
    if (!host) return false;
    if (httpsOrigin && host.toLowerCase() === new URL(httpsOrigin).host) return true;
    const m = host.toLowerCase().match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
    if (!m || Number(m[2] ?? 80) !== port) return false;
    const names = new Set([...addresses, ...readSettings(home.settings).settings.otherNames]);
    return names.has(m[1]!);
  };
  /**
   * Whether the browser says another website sent this press. `Sec-Fetch-Site` is the browser's own word, which a page
   * cannot set; only `same-origin` is the Board's own page. `Origin`, when sent, must be the Board's own. A request
   * carrying neither is not a browser's and is served: this fences off other websites, the Host rule fences off other
   * names. A page is only read, so a link to it opened from anywhere, a chat included, opens it.
   */
  const fromAnotherSite = (request: Request): boolean => {
    if (request.method === "GET") return false;
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return true;
    const origin = request.headers.get("origin");
    if (origin === null) return false;
    try {
      const u = new URL(origin);
      return !(u.protocol === new URL(request.url).protocol && own(u.host));
    } catch { return true; }
  };

  /** The backup's deps for one request, on its own store connection. */
  const backupDeps = (q: SQL): BackupDeps => ({ home, sql: q, clock, machine, programs: deps.programs, ...(deps.runner ? { runner: deps.runner } : {}), ...(deps.platform ? { platform: deps.platform } : {}) });
  // A Yandex sign-in's outcome arrives after its press has its answer: it is kept on a connection of its own then.
  const backupBoard: BackupBoard = { signin: null, later: async (work) => { await read(work); } };

  const fileStop = new AbortController();
  const backupStop = new AbortController();
  const backupWork = new Set<Promise<unknown>>();
  const ownedBackup = async <T>(request: Request, work: (q: SQL, signal: AbortSignal) => Promise<T>): Promise<T | undefined> => {
    const running = read((q) => within(clock, 30, AbortSignal.any([request.signal, backupStop.signal]), async (signal) => {
      if (signal.aborted) return undefined;
      // Before the first person exists, setup still belongs to the Board's stop and clock.
      if (!(await q`select 1 from chats where general and state = 'open' and gone_at is null limit 1`).length) return await work(q, signal);
      return (await backupJob(backupDeps(q), signal, (sig) => work(q, sig)))?.done;
    }));
    backupWork.add(running);
    try { return await running; } finally { backupWork.delete(running); }
  };

  const answer = async (request: Request, server: Server<FileChannel>): Promise<Response | undefined> => {
    const path = new URL(request.url).pathname;
    const apiPath = path === api.PREFIX || path.startsWith(`${api.PREFIX}/`);
    // A refused caller learns nothing and moves nothing, the API's as JSON, before anything is read (BD03 BD63).
    if (!own(request.headers.get("host")) || fromAnotherSite(request)) return apiPath ? api.errorAnswer("missing") : missing();
    const networkRequest = request;
    if (apiPath) return api.answer(request, server, apiBoard);
    // The stylesheet and the fonts need no store: they answer before anything is read.
    if (request.method === "GET") { const own = asset(path); if (own) return own; }
    const refusedCaller = () => path === "/join" || path === "/join/status" ? Response.json({ state: "refused" }) : missing();
    // While the database does not answer, no machine is told it was refused or that a thing is not there: it asks again.
    const unavailable = () => new Response(null, { status: 503 });
    const answered = <T>(got: T | null | undefined, ok: (v: T) => Response | Promise<Response>) => got === undefined ? unavailable() : got === null ? missing() : ok(got);
    const machineRoutes = new Set(["/join/status", "/secrets/fetch", "/secrets/tool", "/secrets/signin", "/logins/code", "/backup/keys", "/files"]);
    if (request.method === "POST" && (machineRoutes.has(path) || path === "/join" || path === "/backup/reading" || path === "/backup/rejoin")) {
      let caller: string;
      try { caller = decodeURIComponent(request.headers.get(FILE_HEADERS.machine) ?? ""); } catch { return refusedCaller(); }
      const key = request.headers.get(FILE_HEADERS.key);
      if (!caller) return refusedCaller();
      if (path === "/backup/reading" || path === "/backup/rejoin") {
        const keys = keysOf(home);
        if (!keys || request.headers.get("x-imprnt-proof") !== recoveryProof(keys, caller)) return refusedCaller();
      } else if (path === "/join") {
        // Joining asks the household for permission; no existing machine credential is possible yet.
        if (!/^[a-z0-9][a-z0-9-]{0,39}$/i.test(caller) || !key || !/^[a-f0-9]{64}$/.test(key)) return refusedCaller();
      } else {
        // A retired machine still proves itself with its own key, to be told it is retired (SE16).
        const hash = keyHash(key ?? "");
        const allowed = await read(q => q`select 1 from machines where machine = ${caller} and kind = 'added'
          and ((key_hash = ${hash} and (state = 'joined' or (${path === "/join/status"} and state = 'asking')))
            or (${path === "/secrets/fetch"} and state = 'retired' and retired_key_hash = ${hash}))`);
        if (allowed === undefined) return unavailable();
        if (!allowed.length) return refusedCaller();
      }
    }
    // Every body but a vault push, which goes to disk as it arrives, is bounded here, chunked too.
    if (request.method !== "GET" && request.method !== "HEAD" && !path.startsWith("/git/")) {
      const bytes = await boundedBody(request);
      if (bytes === null) return tooLarge();
      request = new Request(request, { body: bytes });
    }
    // An added machine's join request and its later calls, which prove it is that machine with its key (IH22).
    if (request.method === "POST" && (path === "/join" || path === "/join/status")) {
      const body = await request.json().catch(() => ({})) as { machine?: unknown; key?: unknown; verifier?: unknown };
      const state = await read((q) => path === "/join"
        ? askToJoin(q, { machine: body.machine, key: body.key, verifier: body.verifier, address: server.requestIP(networkRequest)?.address ?? null }, clock.now(), readSettings(home.settings).settings.joinKeyLife)
        : joinState(home, q, { machine: body.machine, key: body.key }, clock.now()));
      return state === undefined ? unavailable() : Response.json(state);
    }
    // An added machine fetches what the Board set or removed for it, proving it is that machine with its key (decision 2).
    if (request.method === "POST" && path === "/secrets/fetch") {
      const body = await request.json().catch(() => ({})) as { machine?: unknown; key?: unknown; have?: unknown };
      const got = await read((q) => handOut(home, q, body));
      return answered(got, (g) => Response.json(g));
    }
    // An added machine's tool proxy asks for a tool login's token, proving it is that machine with its key (SE10).
    if (request.method === "POST" && path === "/secrets/tool") {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const got = await read((q) => tokenFor(q, home, readSettings(home.settings), body));
      return answered(got, (g) => Response.json(g));
    }
    // An added machine's turn needs a fresh sign-in link for a person's tool: made here, where its callback lands (LG42 SE07).
    if (request.method === "POST" && path === "/secrets/signin") {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const got = await read((q) => signInFor(q, home, readSettings(home.settings), machine, clock, body));
      return answered(got, (g) => Response.json(g));
    }
    // An added machine's Claude login asks for the code pasted for it, proving it is that machine with its key (LG05 SE04).
    if (request.method === "POST" && path === "/logins/code") {
      const body = await request.json().catch(() => ({})) as Record<string, unknown>;
      const got = await read((q) => codeFor(q, home, clock, body));
      return answered(got, (g) => Response.json(g));
    }
    // File sockets use one acknowledged piece at a time; the machine and ownership are proven before upgrade.
    if (path === "/files" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const h = (k: keyof typeof FILE_HEADERS) => request.headers.get(FILE_HEADERS[k]);
      const named = (k: "machine" | "name") => { try { return decodeURIComponent(h(k) ?? ""); } catch { return null; } };
      const r = { machine: named("machine"), key: h("key"), worker: Number(h("worker")), name: named("name"), workerFile: Number(h("workerFile")) };
      const channel = new FileChannel(clock, AbortSignal.any([request.signal, fileStop.signal]));
      if (h("worker") !== null) {
        const response = Promise.withResolvers<Response | undefined>();
        let upgraded = false;
        trackFile(read(q => workerFileIn(q, home, { machine, clock, fileIO: deps.fileIO }, r, async () => {
          fileOwners.set(channel, server);
          upgraded = server.upgrade(request, { data: channel });
          if (!upgraded) fileOwners.delete(channel);
          response.resolve(upgraded ? undefined : await missing());
          if (!upgraded) throw new Error(line("copyFailed"));
          return channel.stream();
        })).then(async at => {
          if (upgraded && at) { channel.send(JSON.stringify({ path: at })); await channel.next(); }
          else if (!upgraded) response.resolve(at === undefined ? unavailable() : await missing());
        }).catch(async () => { if (!upgraded) response.resolve(await missing()); }).finally(() => channel.close()));
        return await response.promise;
      }
      const file = await read(q => workerFileOut(q, r));
      if (file === undefined) { channel.close(); return unavailable(); }
      if (!file || linkFree(home.root, file, "file") !== "ok") { channel.close(); return missing(); }
      fileOwners.set(channel, server);
      if (!server.upgrade(request, { data: channel })) { fileOwners.delete(channel); channel.close(); return missing(); }
      trackFile(channel.file(deps.fileIO?.open(file) ?? Bun.file(file)).then(() => channel.next()).catch(() => {}).finally(() => channel.close()));
      return undefined;
    }
    // Attached media downloads have the same machine proof; their request is small.
    if (request.method === "POST" && path === "/files") {
      server.timeout(networkRequest, 60);
      const body = await request.json().catch(() => ({})) as { machine?: unknown; key?: unknown; file?: unknown };
      const file = await read(q => fileFor(q, body));
      return answered(file, (f) => linkFree(home.root, f, "file") === "ok" ? new Response(Bun.file(f)) : missing());
    }
    // An added machine gets the backup's two keys and its destinations here, proving it is that machine with its key (BK19).
    if (request.method === "POST" && path === "/backup/keys") {
      const body = await request.json().catch(() => ({})) as { machine?: unknown; key?: unknown };
      const keys = await read((q) => keysFor(home, q, body));
      return answered(keys, (k) => Response.json(k));
    }
    // Recovery may read before replacing an added machine's credentials: the proof alone holds the read lock.
    if (request.method === "POST" && path === "/backup/reading") {
      server.timeout(networkRequest, 0);
      const body = await request.json().catch(() => ({})) as { machine?: unknown; proof?: unknown; unread?: unknown };
      try { return await readingFor(home, machine, body, keysOf(home), request.signal) ?? missing(); } catch { return unavailable(); }
    }
    // An added machine's whole restore gets its place back here, proving it holds the recovery file (BK16).
    if (request.method === "POST" && path === "/backup/rejoin") {
      const body = await request.json().catch(() => ({})) as { machine?: unknown; key?: unknown; proof?: unknown; verifier?: unknown };
      const got = await read((q) => rejoinFor(home, q, { ...body, address: server.requestIP(networkRequest)?.address ?? null }, keysOf(home)));
      return answered(got, (g) => Response.json(g));
    }
    // Yandex Disk's sign-in link, asked of rclone here on the main machine, so a browser on any machine is sent on (BK18).
    if (request.method === "GET" && path === "/backup/yandex/auth") {
      const to = await yandexLink(backupBoard.signin);
      return to ? Response.redirect(to, 302) : missing();
    }
    // An added machine's vault copies sync here, proving it is that machine with its key (SY01, decision 1).
    // Held open as long as the backend may work on it, which its own time limit and the request's end bound (SY17).
    if (path.startsWith("/git/")) {
      server.timeout(networkRequest, 0);
      // A file's bytes stream with no store connection held: the store proves the caller first, then is let go (SY21).
      if (filesRoute(path)) {
        const who = await read((q) => filesCaller(q, request));
        if (who instanceof Response) return who;
        return answered(who, async (machine) => (await filesEndpoint({ home, programs: deps.programs, clock }, request, machine)) ?? missing());
      }
      return answered(await read((q) => gitEndpoint({ home, sql: q, programs: deps.programs, clock }, request)), (r) => r);
    }
    if (request.method === "GET") {
      await lookUp();
      if (path === "/") return await status(undefined, new URL(request.url).searchParams.get("history"));
      if (path === "/workers") {
        const rows = await read((q) => workersData(q));
        const page = pageOf();
        if (api.apiCall.getStore()) return rows === undefined ? api.errorAnswer("unavailable") : json({ type: "page", page: api.workersView(page, rows, readSettings(home.settings).agents) }, page);
        const open = new URL(request.url).searchParams.get("finished") === "1";
        return html(rows === undefined ? emptyPage(page, "navWorkers", "workersUnreadable") : workersPage(page, rows, readSettings(home.settings).agents, undefined, open), page);
      }
      if (path === "/backup") {
        // The Backup page, with the files of the copy picked, if any (BK15).
        const page = pageOf();
        const picked = new URL(request.url).searchParams.get("copy");
        const asked: BackupPressed = { signin: backupBoard.signin, ...(picked && /^\d+$/.test(picked) ? { copy: Number(picked), history: new URL(request.url).searchParams.get("history") === "1" } : {}) };
        if (api.apiCall.getStore()) {
          // A read again, or one with no copy picked, reads the store alone: no backup job, no archive (BD65).
          const data = api.apiCall.getStore()!.refresh || asked.copy === undefined ? await read((q) => backupData(backupDeps(q), asked, undefined, false))
            : await ownedBackup(request, (q, signal) => backupData(backupDeps(q), asked, signal));
          return json({ type: "page", page: api.backupView(page, data) }, page);
        }
        const body = await ownedBackup(request, (q, signal) => backupPage(page, backupDeps(q), asked, signal));
        return html(body ?? emptyPage(page, "navBackup", "storeUnreadable"), page);
      }
      if (path === "/logs") {
        // The main machine's logs, one at a time, by its name in the page's own list (BD66).
        const page = pageOf();
        const shown = readLog(home, new URL(request.url).searchParams.get("log") ?? "hub", clock.now());
        if (!shown) return api.apiCall.getStore() ? api.errorAnswer("missing") : missing();
        return api.apiCall.getStore() ? json({ type: "page", page: api.logsView(page, home, shown) }, page) : html(logsPage(page, home, shown), page);
      }
      const worker = path.match(/^\/workers\/(\d+)$/);
      if (worker) return await workerView(Number(worker[1]));
      const empty: Record<string, [LineKey, LineKey]> = {
        "/watchers": ["navWatchers", "watchersNotInVersion"],
      };
      if (empty[path]) { const page = pageOf(); return html(emptyPage(page, ...empty[path]!), page); }
      if (path === "/dashboards") {
        const at = up;
        const address = readSettings(home.settings).settings.dashboards ?? (at ? grafanaUrl(at) : null);
        if (address === null) return missing();
        const page = pageOf();
        if (at) page.charts = allFrames(page, at);
        // Only the Hub's own Grafana, there and not answering, is said to be down: an address set by hand has no frames of its own.
        return html(dashboardsPage(page, address, at !== null || grafanaAt(home) === null), page);
      }
      // A chart's link to one message: its chat, or the line that says it moved to the backups (GF12 GF19).
      const linked = path.match(/^\/messages\/(\d+)$/);
      if (linked) {
        const to = await read((q) => messageLink(q, Number(linked[1]), (at) => shownTime(at, readSettings(home.settings).settings.timeZone)));
        if (!to) return missing();
        // Its chat's history from that message on, the message itself first and in view, however old (GF12).
        if ("chat" in to) return new Response(null, { status: 303, headers: { location: `/chats/${to.chat}?before=${Number(linked[1]) + 1}#message-${linked[1]}` } });
        const page = pageOf();
        return html(emptyPageWith(page, to.moved), page);
      }
      if (path === "/settings") return settingsView({ index: true, tab: "agents" });
      // Each tab at its own address, and the pages under a tab: add a setup, a person, add a person, the shared notes' rules.
      const tab = path.match(/^\/settings\/([a-z]+)(?:\/(.+))?$/);
      if (tab && (TABS as readonly string[]).includes(tab[1]!)) {
        const sub = tab[2];
        const known = sub === undefined || (tab[1] === "agents" && (sub === "new" || COMBOS.some((c) => `new/${c.id}` === sub))) || (tab[1] === "people" && (sub === "new" || /^\d+$/.test(sub))) || (tab[1] === "household" && sub === "shared-notes") || (tab[1] === "plugins" && /^[a-z0-9]+$/.test(sub));
        if (!known) return missing();
        // A tool sign-in that came back opens on its person's page, with what it did (LG30).
        const done = toolResult(new URL(request.url).searchParams.get("done"));
        const list = tab[1] === "plugins" ? new URL(request.url).searchParams.get("list") : null;
        return settingsView({ tab: tab[1] as Tab, ...(sub ? { sub } : {}) }, null, undefined, { ...(done ? { toolNote: done } : {}), ...(list ? { list } : {}) });
      }
      // The pages Settings took in answer at their new homes.
      // The Advanced tab's tuning is in the Household and Chats tabs' sections now, behind Show advanced settings.
      const moved: Record<string, string> = { "/secrets": "/settings/keys", "/plugins": "/settings/plugins", "/zone": "/settings/household/shared-notes", "/tools": "/settings/people",
        "/settings/advanced": "/settings/household" };
      if (moved[path]) {
        const done = path === "/tools" ? new URL(request.url).searchParams.get("done") : null;
        return new Response(null, { status: 303, headers: { location: done ? `${moved[path]}?done=${encodeURIComponent(done)}` : moved[path]! } });
      }
      if (path === "/chats/search") {
        // A read only, from the API or a browser alike (BD65 BD71).
        const found = await read((q) => searchMessages(q, new URL(request.url).searchParams.get("q")));
        const page = pageOf();
        if (api.apiCall.getStore()) return found === undefined ? api.errorAnswer("unavailable") : json({ type: "page", page: api.searchView(page, found) }, page);
        return html(found === undefined ? emptyPage(page, "searchTitle", "storeUnreadable") : searchPage(page, found), page);
      }
      if (path === "/chats") {
        const chats = await read((q) => chatsData(q, clock.now(), readSettings(home.settings).settings.spendPeriod));
        const held = await read((q) => heldMessages(q));
        const page = pageOf();
        const r = readSettings(home.settings);
        if (api.apiCall.getStore()) {
          const people = await read((q) => q`select id, name from people order by id` as Promise<{ id: number; name: string }[]>);
          return chats === undefined || people === undefined ? api.errorAnswer("unavailable")
            : json({ type: "page", page: api.chatsView(page, chats, r.agents, held ?? [], r.settings.timeZone, people.map((p) => ({ id: Number(p.id), name: p.name }))) }, page);
        }
        return html(chats === undefined ? emptyPage(page, "navChats", "storeUnreadable") : chatsPage(page, chats, r.agents, held ?? [], r.settings.timeZone), page);
      }
      if (path === "/tools/callback") {
        // The browser back from a tool's own sign-in, sent on to a clean result page once handled (LG30).
        // A callback the store could not handle is sent on all the same, so its code and state never stay in the address.
        const to = await read((q) => toolCallback(q, home, readSettings(home.settings), clock, new URL(request.url)));
        return new Response(null, { status: 303, headers: { location: to ?? resultPage(line("storeUnreadable")), "x-frame-options": "DENY" } });
      }
      const provider = path.match(/^\/providers\/([a-z0-9._-]+)$/i);
      if (provider) return await providerView(provider[1]!);
      // A message's attachment, found by its id, its message and its chat, never by a path (BD73).
      const file = path.match(/^\/chats\/(\d+)\/files\/((?:in|out)-\d+)$/);
      if (file) {
        const got = await read((q) => attachmentFile(q, home, Number(file[1]), file[2]!));
        if (got === undefined) return api.apiCall.getStore() ? api.errorAnswer("unavailable") : unavailable();
        return got ? attachmentResponse(got) : missing();
      }
      const chat = path.match(/^\/chats\/(\d+)$/);
      if (chat) {
        const before = new URL(request.url).searchParams.get("before");
        return await chatView(Number(chat[1]), undefined, before && /^-?\d+$/.test(before) ? Number(before) : null);
      }
      return missing();
    }
    if (request.method !== "POST") return missing();
    // A backup setup makes the archives and a restore reads one: held open as long as the backup's programs work on it.
    if (path.startsWith("/backup/")) server.timeout(networkRequest, 0);
    if (path === "/check") return pressed();
    // Sync now: one request for every machine the Hub expects (SY23).
    if (path === "/sync") {
      const asked = await read(async (q) => { await askSyncNow(q); return true; });
      if (asked === undefined && api.apiCall.getStore()) return api.errorAnswer("unavailable");
      return await status(line(asked ? "statusSyncAsked" : "storeUnreadable"));
    }
    const form = await request.formData();
    // A provider's Log in, Cancel or pasted code (LG03 LG05 LG06).
    const press = path.match(/^\/providers\/([a-z0-9._-]+)\/(login|cancel|code)$/i);
    if (press) {
      const said = await read((q) => providerPress(q, home, readSettings(home.settings), machine, press[1]!, press[2]!, form, clock.now()));
      if (said === undefined) return api.apiCall.getStore() ? api.errorAnswer("unavailable") : await providerView(press[1]!, line("storeUnreadable"));
      if (said === null) return missing();
      return await providerView(press[1]!, said, press[2] === "code" && said === line("loginSent") ? Number(form.get("id")) : undefined);
    }
    // A secret's Set, Change, Show or Remove (SE06 SE13 SE14 SE15).
    const secret = path.match(/^\/secrets\/(set|show|remove)$/);
    if (secret) {
      const v = await read((q) => secretPress(q, home, readSettings(home.settings), machine, clock, secret[1]!, form));
      if (v === undefined) return await settingsView({ tab: "keys" }, null, undefined, { secrets: { notice: line("storeUnreadable") } });
      if (v === null) return missing();
      if (v.notice && secret[1] !== "show") log.write("info", "logSettingsSaved", { settings: v.notice });
      return await settingsView({ tab: "keys" }, null, undefined, { secrets: v });
    }
    // A tool's Log in, Change, Cancel or key (LG30 LG41 LG06 LG33).
    const tool = path.match(/^\/tools\/(login|change|cancel|key)$/);
    if (tool) {
      const r = readSettings(home.settings);
      const said = await read((q) => toolPress(q, r, home, machine, clock, tool[1]!, form));
      if (said === null) return missing();
      // The answer is the person's page, at their tools: a saved key or a cancel fades, a sign-in's link stays to be pressed.
      const person = String(form.get("person") ?? "");
      return await settingsView({ tab: "people", sub: person }, null, undefined, said === undefined ? { toolNote: esc(line("storeUnreadable")), toolSaid: { said: line("storeUnreadable") } } : { toolNote: toolNoteHtml(said), toolSaid: said });
    }
    const backup = path.match(/^\/backup\/(setup|yandex|yandex-done|now|recovery|retry|ticks|settings|restore)$/);
    if (backup) {
      const page = pageOf();
      const body = await ownedBackup(request, async (q, signal) => {
        const pressed = await backupPress(backupDeps(q), backupBoard, backup[1]!, form, signal);
        if (pressed === null) return null;
        // A program gets the page as data; a picked copy's files are read again only when it asks for them (BD65).
        if (api.apiCall.getStore()) return api.backupView(page, await backupData(backupDeps(q), { ...pressed, signin: backupBoard.signin }, signal, false));
        return await backupPage(page, backupDeps(q), { ...pressed, signin: backupBoard.signin }, signal);
      });
      if (body === null) return missing();
      if (api.apiCall.getStore()) return body === undefined || typeof body === "string" ? api.errorAnswer("unavailable") : json({ type: "page", page: body }, page);
      return html(typeof body === "string" ? body : emptyPage(page, "navBackup", "storeUnreadable"), page);
    }
    if (path === "/grafana/new-version") {
      // Yes or No on a new version of a dashboard somebody changed (GF22).
      const at = grafanaAt(home);
      const uid = form.get("uid");
      const version = form.get("version");
      if (!at || typeof uid !== "string" || typeof version !== "string") return missing();
      const done = await read(async (q) => { const g = grafanaDepsOf(q); const api = await apiOf(g, at); return api !== null && await answerNewVersion(g, api, uid, version, form.get("answer") === "yes"); });
      if (done === undefined && api.apiCall.getStore()) return api.errorAnswer("unavailable");
      return done ? await status() : missing();
    }
    if (path === "/grafana/docker") {
      // Install on the warning that Docker is missing: Docker after this press, then Grafana (GF01).
      const command = DOCKER_INSTALL[deps.platform ?? process.platform];
      if (!command || !deps.runner) return missing();
      const unattended = command[0] === "sudo" ? ["sudo", "--non-interactive", ...command.slice(1)] : command;
      const installed = await runInstall(deps.runner, unattended, deps.programs);
      const failed = installed ?? await dockerStartup({ home, programs: deps.programs, clock, platform: deps.platform ?? process.platform }, deps.runner);
      // The command to run by hand is the one sudo asked a password for: Docker's install, or else its start.
      const byHand = installed ? command : DOCKER_START[deps.platform ?? process.platform] ?? command;
      if (failed) {
        const shown = await read((q) => machineShown(q, machine)) ?? machine;
        // Only sudo's own word that a password is required makes it the admin password's, which only a person at that
        // machine can give: one warning that says so, until Docker is there (SR16), and a gap line naming the command to
        // run by hand there (GF01). Any other failure is said by its own cause, in plain words, with no command (X03).
        const admin: WarningSaid = { key: "repairAdmin", slots: { Machine: shown, program: { key: "programDocker" } } };
        // The answer to the press is shown once, so the warning keeps the command as its step.
        if (failed === "admin") await read((q) => raiseWarning(q, machine, { kind: "needs-admin", subject: DOCKER_NAME, what: admin, todo: { key: "installNeedsTerminal", slots: { command: shownCommand(byHand) } }, facts: [] }, clock.now()));
        return await status(failed === "admin" ? installCommandRefusal(byHand, false)! : failed === "agent" ? line("repairDockerLoginItem", { Machine: shown })
          : line("repairDockerFailed", { Machine: shown, cause: line(failed === "missing" ? "repairCauseInstallerMissing" : "repairCauseInstallerFailed") }));
      }
      await read((q) => installGrafana(grafanaDepsOf(q)));
      return await status();
    }
    if (path === "/fix") {
      // Fix with an agent: the plan is made on the main machine and asked in a chat with Yes (SR20 SR21).
      const key = form.get("key");
      const done = typeof key === "string" && (await read((q) => pressFix(q, key, clock.now())));
      if (done === undefined && api.apiCall.getStore()) return api.errorAnswer("unavailable");
      return done ? await status(line(done === "busy" ? "repairFixBusy" : "repairFixAsked")) : missing();
    }
    if (path === "/seen") {
      const key = form.get("key");
      const done = typeof key === "string" && (await read((q) => markSeen(q, key, clock.now())));
      if (done === undefined && api.apiCall.getStore()) return api.errorAnswer("unavailable");
      if (done) return await status(line("statusSeenDone"));
      // A Seen pressed again on a page from before the first: the warning it names is already gone.
      const gone = typeof key === "string" && (await read(async (q) => !(await q`select 1 from warnings where key = ${key}`).length));
      return gone ? await status(line("statusSeenAlready")) : missing();
    }
    if (path === "/settings") {
      const typed = typedOf(form);
      const press = pressOf(path, form);
      const tab = tabOfForm(form, typed);
      // The one writer, under the settings' lock in the store: with no store to hold it, nothing is saved.
      const saved = await read((q) => underSettingsLock(q, () => saveSettings(home.settings, typed, String(form.get("version") ?? ""))));
      if (saved === undefined) return settingsView({ tab, notice: line("settingsNoStore"), typed, press });
      if (saved.ok) {
        if (saved.changed.length) log.write("info", "logSettingsSaved", { settings: saved.changed.map((k) => line(SETTINGS[k].label)).join(", ") });
        return settingsView({ tab, notice: line("settingsSaved"), changed: saved.changed, press });
      }
      return settingsView({ tab, notice: saved.line, typed, stale: saved.why === "stale", press });
    }
    if (path === "/settings/current") {
      const action = form.get("draft-action");
      const fields = Object.fromEntries([...form.entries()].filter(([k, v]) => k.startsWith("draft-") && k !== "draft-action" && typeof v === "string").map(([k, v]) => [k.slice(6), String(v)]));
      const typed = typedOf(form);
      const draft = typeof action === "string" && (action.startsWith("/presets/") || action.startsWith("/people/")) ? { presetDraft: { action, fields } } : {};
      return settingsView({ tab: tabOfForm(form, typed), typed, current: true, ...draft, ...("presetDraft" in draft ? { press: { action: String(action), person: fields.person } } : {}) });
    }
    if (path === "/zone") {
      const o = await read((q) => changeRules({ home, sql: q, programs: deps.programs, machine, clock }, { text: String(form.get("text") ?? ""), language: String(form.get("language") ?? ""), yes: form.get("yes") === "yes", version: String(form.get("version") ?? "") }));
      return settingsView({ tab: "household", sub: "shared-notes" }, null, undefined, o === undefined ? {} : { rules: o });
    }
    if (path === "/instructions/save" || path === "/instructions/switch") {
      const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? (name === "text" ? v.replace(/\r\n/g, "\n").trim() : v.trim()) : ""; };
      const said = await read((q) => pressInstructions(q, home, path, text));
      if (said === null) return missing();
      if (said !== undefined) log.write("info", "logAgentsSaved", { what: said });
      // A new instruction's refused save comes back with what was typed, in its open form, on the person's page.
      const typed = path === "/instructions/save" && text("fresh") === "yes" && said !== line("instructionSaved", { name: text("name") })
        ? { person: text("person"), name: text("name"), kind: text("kind"), text: text("text") } : undefined;
      return settingsView({ tab: "people", sub: text("person") }, null, undefined, { instructions: { notice: said ?? line("settingsNoStore"), ...(typed ? { draft: typed } : {}) } });
    }
    if (PLUGIN_PRESS.test(path)) {
      const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? v.trim() : ""; };
      const did = await read((q) => pressPlugin({ sql: q, home, clock, machine, log }, path, text, (name) => form.getAll(name).filter((v) => typeof v === "string")));
      if (did === null) return missing();
      if (did && !did.refused) log.write("info", "logSettingsSaved", { settings: line("pluginsHeading") });
      const [, id] = PLUGIN_PRESS.exec(path)!;
      return settingsView({ tab: "plugins", sub: id! }, null, undefined, { plugins: did ?? { plugin: id!, person: null, notice: line("settingsNoStore"), refused: true } });
    }
    const machinesAct = path.match(/^\/machines\/(yes|remove-pending|name|update|retire|gone|gone-preview|retire-gone|slots|slots-use)$/);
    if (machinesAct) {
      const pressed = await read((q) => machinePress({ home, sql: q, clock, machine, vaultCopies: deps.vaultCopies ?? syncedCopies(home, deps.programs, clock) }, machinesAct[1]!, form));
      const press = pressOf(path, form);
      if (pressed === undefined) return api.apiCall.getStore() ? api.errorAnswer("unavailable") : settingsView({ notice: line("settingsNoStore"), press });
      if (pressed === null) return missing();
      if (pressed.notice) log.write("info", "logSettingsSaved", { settings: pressed.notice });
      // Use pressed on Status's warning is answered there, once it saved; a refused one goes to Settings with its number kept (SL12 BD46).
      if (machinesAct[1] === "slots-use" && form.get("from") === "status" && pressed.notice === line("settingsSaved") && !("kept" in pressed && pressed.kept)) {
        const name = (await read((q) => q`select name from machines where machine = ${String(form.get("machine") ?? "")}`))?.[0]?.name ?? String(form.get("machine") ?? "");
        return await status(line("statusSlotsUsed", { machine: name, fits: String(form.get("fits") ?? "") }), undefined, true);
      }
      return settingsView(pressed.notice ? { notice: pressed.notice, press } : { press }, pressed);
    }
    if (path === "/people/add") {
      // The app, its account ID and the server ID, each in a field of its own, make the account line Add a person reads;
      // a form that posts that line as typed keeps it (BD49).
      const text = (name: string) => String(form.get(name) ?? "").trim();
      const accounts = text("accounts") || (text("app") === "telegram" ? `telegram ${text("account")}` : text("app") ? `discord ${text("account")} ${text("server")} ${text("general")}`.trim() : "");
      const asked = new FormData();
      for (const [k, v] of form.entries()) asked.append(k, v);
      asked.set("accounts", accounts);
      const r = await read((q) => personPress({ home, sql: q, clock, machine, programs: deps.programs }, asked));
      return settingsView({ notice: r?.said ?? line("settingsNoStore"), press: { ...pressOf(path, form), accounts: text("accounts"), name: r?.name ?? text("name"), vault: text("vault"), app: text("app"), account: text("account"), server: text("server") } });
    }
    if (path === "/people/name") {
      const press = pressOf(path, form);
      const said = await read((q) => renamePress({ home, sql: q, clock, machine, programs: deps.programs }, form));
      if (said === undefined) return settingsView({ notice: line("settingsNoStore"), press });
      if (said === null) return missing();
      log.write("info", "logSettingsSaved", { settings: said });
      // A refused name stays in its field as typed, beside why (BD46).
      const draft = said === line("personNotRenamed", { reason: line("personNameBad") }) ? { action: path, fields: { person: String(form.get("person") ?? ""), name: String(form.get("name") ?? "") } } : undefined;
      return settingsView({ notice: said, press, ...(draft ? { presetDraft: draft } : {}) });
    }
    if (path === "/people/quiet") {
      // A person's quiet hours and the line types that still reach them meanwhile, kept with the person in the store (X26).
      const person = Number(form.get("person"));
      // Two times of day make the quiet hours; both empty is none. A form that posts the range as typed keeps it.
      const from = String(form.get("quiet-from") ?? "").trim();
      const until = String(form.get("quiet-to") ?? "").trim();
      const quiet = form.has("quiet") ? String(form.get("quiet") ?? "").trim() : from || until ? `${from}-${until}` : "";
      const kinds = new Set(lineTypes().map(([k]) => k as string));
      // What still reaches the person: only answers, the urgent kinds, or the kinds ticked (X26).
      const mode = String(form.get("important-mode") ?? "custom");
      const important = mode === "answers" ? [] : mode === "urgent" ? urgentLines() : form.getAll("important").map(String).filter((k) => kinds.has(k));
      const press = pressOf(path, form);
      // A refusal keeps every field as typed; the kinds of line are many values of one name, kept one per line.
      const draft = draftOf(path, form);
      if (quiet && !QUIET.test(quiet)) return settingsView({ notice: line("settingsBad", { setting: line("personQuietName"), reason: line("badQuiet", { example: QUIET_EXAMPLE }) }), press, presetDraft: draft });
      // A person's late limits, in seconds, each kept as it is when its field is left empty (MS13 MS07).
      const limits: Record<string, number | null> = {};
      for (const [name] of LIMITS) {
        const typed = String(form.get(name) ?? "").trim();
        if (!typed) { limits[name] = null; continue; }
        if (!/^\d+$/.test(typed) || Number(typed) < 1 || Number(typed) > 86_400) return settingsView({ notice: line("settingsBad", { setting: line("personLimitsName"), reason: line("badSeconds", { min: 1, max: 86_400 }) }), press, presetDraft: draft });
        limits[name] = Number(typed);
      }
      const saved = await read((q) => q`update people set quiet = ${quiet || null}, important = ${q.array(important, "text")},
        ack_limit = coalesce(${limits.ack_limit}::int, ack_limit), start_limit = coalesce(${limits.start_limit}::int, start_limit),
        step_limit = coalesce(${limits.step_limit}::int, step_limit), delivery_limit = coalesce(${limits.delivery_limit}::int, delivery_limit),
        transcribe_limit = coalesce(${limits.transcribe_limit}::int, transcribe_limit)
        where id = ${person} returning id`);
      if (saved === undefined) return settingsView({ notice: line("settingsNoStore"), press, presetDraft: draft });
      if (!saved.length) return missing();
      log.write("info", "logSettingsSaved", { settings: line("personQuietName") });
      return settingsView({ notice: line("settingsSaved"), press });
    }
    // A worker's Stop, which needs no agent: it stops as if its chat stopped it, and its report says where (WK33).
    const stopping = path.match(/^\/workers\/(\d+)\/stop$/);
    if (stopping) {
      const done = await read((q) => stopWorker(q, Number(stopping[1]), "board", clock.now()));
      if (done === undefined) return await workerView(Number(stopping[1]), line("workersUnreadable"));
      return await workerView(Number(stopping[1]), line(done ? "jobStopSent" : "jobStopNotSent"));
    }
    // A council's Stop, which needs no agent and works while its chat's machine is asleep: it stops as the person's stop,
    // and its chat gets one line (CO38); Finish from saved answers for one stuck closing (CO39).
    const council = path.match(/^\/councils\/(\d+)\/(stop|finish)$/);
    if (council) {
      const page = pageOf();
      const id = Number(council[1]);
      const done = await read((q) => council[2] === "stop" ? stopCouncil(q, id, "board", clock.now())
        : q.begin((tx) => finishCouncil(tx, id, readSettings(home.settings).agents, clock.now())));
      if (done === undefined) return api.apiCall.getStore() ? api.errorAnswer("unavailable") : html(emptyPage(page, "navWorkers", "workersUnreadable"), page);
      const said = line(done ? (council[2] === "stop" ? "councilBoardStopped" : "councilBoardFinished") : council[2] === "stop" ? "jobStopNotSent" : "councilFinishNotStarted");
      const rows = await read((q) => workersData(q));
      if (api.apiCall.getStore()) {
        return rows === undefined ? api.errorAnswer("unavailable") : json({ type: "page", page: { ...api.workersView(page, rows, readSettings(home.settings).agents), notice: api.noticeOf(said, !done) } }, page);
      }
      return html(rows === undefined ? emptyPage(page, "navWorkers", "workersUnreadable") : workersPage(page, rows, readSettings(home.settings).agents, said), page);
    }
    // A worker's, a council's or a move's Stop or Cancel: the job stops as if its chat stopped it (BD52 BD53 BD55).
    const job = path.match(/^\/jobs\/(\d+)\/stop$/);
    if (job) {
      const result = await read(async (q) => {
        // Only the jobs the Board offers a Stop for: a chat's move, a worker's and a council's; never the machine's own.
        const r = (await q`select chat, worker from jobs where id = ${Number(job[1])} and kind in ('move', 'worker', 'council')` as { chat: number; worker: number | null }[])[0];
        if (!r) return null;
        // A job is one attempt. A stale page still stops its worker after that attempt returned to Waiting.
        const stopped = r.worker !== null ? await stopWorker(q, Number(r.worker), "board", clock.now()) : await stopFromBoard(q, Number(job[1]));
        return { chat: r.chat, stopped };
      });
      if (result === undefined && api.apiCall.getStore()) return api.errorAnswer("unavailable");
      if (!result) return missing();
      return await chatView(Number(result.chat), line(result.stopped ? "jobStopSent" : "jobStopNotSent"));
    }
    const act = path.match(/^\/chats\/(\d+)\/(reopen|rename|compact|reconnect|pause|resume|restart|setup|kept|harvest|harvest-limit|harvest-again)$/);
    if (act) {
      const said = await read((q) => chatAction(q, home, Number(act[1]), act[2]!, form, clock.now()));
      if (said === undefined) return api.apiCall.getStore() ? api.errorAnswer("unavailable") : await chatView(Number(act[1]), line("storeUnreadable"));
      if (said === null) return missing();
      log.write("info", "logSettingsSaved", { settings: said });
      return await chatView(Number(act[1]), said, null);
    }
    const chatPress = path.match(/^\/chats\/(\d+)\/(progress|stop)$/);
    if (chatPress) {
      const id = Number(chatPress[1]);
      if (chatPress[2] === "stop") {
        // Stop for the chat's running turn, its brief's, background work's and a handover's too (PC30 BD59): the turn's machine ends it through its job.
        const done = await read((q) => stopTurns(q, id));
        if (done === undefined) return api.apiCall.getStore() ? api.errorAnswer("unavailable") : await chatView(id, line("storeUnreadable"));
        return await chatView(id, line(done ? "chatStopSent" : "jobStopNotSent"));
      }
      // A chat's own choices, or the default for an empty one (PC20), stored with the chat and read at its card's next edit (PC21).
      const pick = (name: string, choices: readonly string[]) => { const v = String(form.get(name) ?? ""); return choices.includes(v) ? v : null; };
      const saved = await read((q) => q`update chats set after_answer = ${pick("afterAnswer", AFTER_ANSWER)},
                                          detail = ${pick("detail", DETAILS)} where id = ${id} returning id`);
      if (saved === undefined) return api.apiCall.getStore() ? api.errorAnswer("unavailable") : await chatView(id, line("storeUnreadable"));
      if (!saved.length) return missing();
      log.write("info", "logSettingsSaved", { settings: line("chatProgressHeading") });
      return await chatView(id, line("settingsSaved"));
    }
    if (path === "/engine-install") {
      const target = { machine: String(form.get("machine") ?? ""), engine: String(form.get("engine") ?? "") };
      if (form.get("answer") === "yes") {
        await read(q => askEngineInstall(q, home, target.machine, target.engine));
      }
      return settingsView({ press: { action: path, group: target.engine } }, null, form.get("answer") === "preview" ? target : undefined);
    }
    if (path.startsWith("/presets/")) {
      const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? v.trim() : ""; };
      const people = await read((q) => q`select id, name from people` as Promise<{ id: number; name: string }[]>);
      const names = Object.fromEntries((people ?? []).map((p) => [String(p.id), p.name]));
      // A new setup on an effort its engine's latest list for one of its models lacks is refused in the engine's terms (EN25).
      const adding = path === "/presets/add" ? presetOfForm(text, (name) => form.getAll(name).map(String)) : null;
      // Whether an OpenCode model sees images is what its provider lists, kept with the preset; unknown keeps what it had (VN20).
      const listed = async (p: Partial<Preset> | undefined) => p?.provider === "openrouter" ? (await models()).find((m) => m.id === p.model) : undefined;
      const seen = async (p: Partial<Preset> | undefined) => p?.engine === "opencode" ? (await listed(p))?.images : undefined;
      if (adding && await seen(adding)) adding.images = true;
      // A name left empty is made from the choices, as the form shows it, and made again as they change (EN23).
      if (adding && !adding.description && text("from-add") && adding.engine && adding.pays && adding.model) adding.description = generatedName({ engine: adding.engine, pays: adding.pays, model: adding.model, provider: adding.provider ?? "" }, (await listed(adding))?.name);
      const old = path === "/presets/edit" ? findPreset(readSettings(home.settings).agents, text("preset")) : undefined;
      const edited = old && { ...old, model: text("model-other") || text("model") || old.model, effort: text("effort") || old.effort };
      const editImages = await seen(edited);
      const editName = !old || !edited ? "" : text("description") && typedName({ ...old, description: text("description") }, (await listed(old))?.name) || generatedName(edited, (await listed(edited))?.name);
      const editUnlisted = edited && presetId(edited) !== presetId(old) ? await read((q) => effortUnlisted(q, edited, [edited.model])) : null;
      const unlisted = adding && !presetProblem(adding) ? await read((q) => effortUnlisted(q, adding as Preset, modelsOf(adding as Preset))) : null;
      const changes: Record<string, (a: Agents) => Changed> = {
        "/presets/add": (a) => unlisted ? { refused: line("presetNotAdded", { reason: unlisted }) } : addPreset(a, adding, clock.now()),
        "/presets/room": (a) => setRoom(a, text("preset"), text("room")),
        "/presets/edit": (a) => editUnlisted ? { refused: line("defaultNotSaved", { reason: editUnlisted }) } : editPreset(a, text("preset"), { model: edited?.model, effort: edited?.effort, ...(form.has("compaction") ? { compaction: text("compaction") } : {}), description: editName, key: text("key"), images: editImages, room: text("room"),
          background: text("background"), notice: text("notice"), hold: text("hold"), ...(form.has("models") ? { models: form.getAll("models").map(String) } : {}) }),
        "/presets/remove": (a) => stuck ? { refused: line("presetChatsStay", { preset: presetName(gone!), n: stuck }) } : removePreset(withoutPreset(a, text("preset")), text("preset"), names),
        "/presets/household": (a) => setHousehold(a, text("preset") || null),
        "/presets/machine": (a) => setHouseholdMachine(a, text("machine")),
        "/presets/person": (a) => setPerson(a, text("person"), { preset: text("preset"), machine: text("machine"), fallback: text("fallback") }),
        // The model a person's chats are harvested with, and whether the daily harvest's line alerts them (HV31 X32).
        "/presets/harvest": (a) => setHarvest(a, text("person"), { model: text("harvest-model"), alert: text("harvest-alert") }),
        // A person's default council, named councils and default seats (CO07 CO09).
        "/presets/councils": (a) => setCouncils(a, text("person"), { council: text("council"), councils: text("councils"), seats: text("seats") }),
        // Page 208's settings on the Board (X16): a plan preset's three lines and the plan logins.
        "/presets/lines": (a) => setLines(a, text("preset"), { background: text("background"), notice: text("notice"), hold: text("hold") }),
        // A login's machines come as boxes by machine, one value each, or as one typed list.
        "/presets/login": (a) => setLogin(a, { engine: text("engine"), person: text("person"), machines: form.getAll("machines").map(String).filter(Boolean).join(", "), remove: text("remove") === "yes" }),
        // A person's tool, its address, and whether it signs in or takes a key (LG30 LG33).
        "/presets/tool": (a) => setTool(a, { person: text("person"), name: text("name"), url: text("url"), login: text("login"), clientId: text("clientId"), scopes: text("scopes"), remove: text("remove") === "yes" }),
      };
      // A preset's chats move to the household default as it goes, so each must be able to run there (EN27).
      const gone = path === "/presets/remove" ? findPreset(readSettings(home.settings).agents, text("preset")) : undefined;
      const stuck = gone ? await read((q) => cannotLeave(q, readSettings(home.settings).agents, text("preset"))) ?? 0 : 0;
      const change = changes[path];
      if (!change) return missing();
      // A person's own default is kept by their id, and only for one of the household's people in the store.
      if ((path === "/presets/person" || path === "/presets/tool" || path === "/presets/councils" || path === "/presets/harvest") && !names[text("person")]) return missing();
      let switched: Awaited<ReturnType<typeof switchChats>> | null = null as Awaited<ReturnType<typeof switchChats>> | null;
      const before = new Set(readSettings(home.settings).agents.presets.map(presetId));
      // A tool's login made for an address the saved settings no longer give it is retired under the same lock (LG29).
      const saved = await read((q) => underSettingsLock(q, async (tx) => {
        const done = saveAgents(home.settings, text("version"), change);
        if (done.ok) {
          const now = readSettings(home.settings).agents;
          await retireUnbound(tx, home, now, clock.now());
          // The card's preset lands on a new ID when its model, effort or compaction changed, and its chats follow it (EN04).
          const to = old && now.presets.map(presetId).find((id) => !before.has(id));
          if (old && to) await followPreset(tx, now, presetId(old), to, clock.now());
          if (gone && now.household) await leavePreset(tx, now, text("preset"), now.household, clock.now());
          if (path === "/presets/household" && text("chats") === "all") switched = await switchChats(tx, now, text("preset"), clock.now());
          // A chat that follows its default changes with it, whichever save changed it (EN37).
          await followDefaults(tx, now, clock.now());
        }
        return done;
      }));
      if (saved === undefined) return settingsView({ notice: line("settingsNoStore"), press: pressOf(path, form) });
      if (saved.ok) log.write("info", "logAgentsSaved", { what: saved.said });
      const chosen = findPreset(readSettings(home.settings).agents, text("preset"));
      const said = switched && chosen ? line(switched.cannot ? "chatsSwitchedSome" : "chatsSwitched", { n: switched.asked, k: switched.cannot, setup: presetName(chosen) }) : undefined;
      // The preset the press was about, under the new ID a save gave it (EN04).
      const landed = readSettings(home.settings).agents.presets.map(presetId).find((id) => !before.has(id)) ?? (text("preset") || undefined);
      // The household default chosen on the Chats tab answers with that tab, as its section stands there.
      return settingsView({ notice: saved.ok ? said ?? saved.said : saved.line, stale: !saved.ok && saved.why === "stale", press: pressOf(path, form), ...(landed ? { landed } : {}),
        ...(path === "/presets/household" && text("from") === "chats" ? { tab: "chats" as const } : {}),
        ...(!saved.ok ? { presetDraft: (() => { const d = draftOf(path, form); return d; })() } : {}) });
    }
    return missing();
  };

  /** What the API reads of this Board: its own answer, what it is, and the summary, which starts nothing (BD65 BD67). */
  const apiBoard: api.ApiBoard<FileChannel> = {
    answer,
    meta: async () => { await lookUp(); return api.metaOf(pageOf(), machine); },
    summary: async () => { await lookUp(); return api.summaryOf({ home, now: () => clock.now(), page: pageOf, read, lastEnded, shownWarnings,
      check: () => ({ running: running !== null, last }), grafanaUp: () => up !== null }); },
  };

  // Tailscale supplies the name and certificate; this listener binds only to its address (IH20 LG30).
  // Refresh through cert before expiry. Bun cannot reload TLS; reopen only when the certificate changes.
  const refreshHttps = async (signal: AbortSignal) => {
    try {
      const answer = await deps.tailscale.certificate({ programs: deps.programs, clock, signal });
      if (signal.aborted) return;
      if (!("certificate" in answer)) {
        publishReturn(home, answer);
        httpsOrigin = null;
        await stopTls();
        return;
      }
      const c = answer.certificate;
      if (!tlsServer || servedCertificate !== c.cert) {
        const httpsPort = tlsServer?.port ?? c.port;
        await stopTls();
        tlsServer = bindOnly(tailscale, [tailscale], (hostname) => Bun.serve({ hostname, port: httpsPort, tls: { cert: c.cert, key: c.key }, fetch: answerRequest, websocket, maxRequestBodySize: NO_SERVER_LIMIT }));
        servedCertificate = c.cert;
      }
      httpsOrigin = `https://${c.name}:${tlsServer.port}`;
      publishReturn(home, { origin: httpsOrigin });
    } catch {
      publishReturn(home, { why: "unavailable" });
      httpsOrigin = null;
      await stopTls();
    }
  };
  const answerRequest = answer;
  const startHttps = () => {
    httpsWork ??= (async () => {
      if (httpsStop.signal.aborted) return;
      const stop = new AbortController();
      const signal = AbortSignal.any([httpsStop.signal, stop.signal]);
      const admitted = await read(q => asJob(q, { chat: null, kind: "https-certificate", label: line("jobHttpsCertificate"), machine,
        at: clock.now(), cancellable: false, holder: "board" }, stop, () => refreshHttps(signal), () => clock.now()));
      if (admitted && "done" in admitted && !signal.aborted) httpsCheckedAt = clock.now().getTime();
    })().finally(() => { httpsWork = null; });
    return httpsWork;
  };
  const stopHttpsTimer = clock.every(60_000, () => { if (!httpsOrigin || clock.now().getTime() - httpsCheckedAt >= 6 * 60 * 60_000) void startHttps(); });
  const servers: Server<FileChannel>[] = [];
  try {
    for (const hostname of wanted) servers.push(bindOnly(hostname, [tailscale, "127.0.0.1"], (h) => Bun.serve({ hostname: h, port, fetch: answer, websocket, maxRequestBodySize: NO_SERVER_LIMIT })));
    // Where the servers are bound, as each says itself: what the Host rule answers to and what the check judges (IH20).
    addresses = servers.map((server) => server.hostname ?? "");
    await read(q => endLeft(q, machine, "board", clock.now()));
    await startHttps();
    log.write("info", "logBoardStarted", { port });
  } catch (e) {
    // An address that cannot be bound, or a start that cannot be logged, leaves nothing of this Board behind.
    stopTimer();
    stopHttpsTimer();
    httpsStop.abort();
    await stopTls();
    clearReturn(home, httpsOrigin);
    for (const server of servers) await stopServer(server);
    throw e;
  }
  let stopped = false;
  return {
    addresses,
    port,
    url: `http://127.0.0.1:${port}`,
    pending: async () => { await ticking; await running; await httpsWork; await engineReading; },
    checking: () => running !== null,
    async stop() {
      if (stopped) return;
      stopped = true;
      checkStop.abort();
      engineStop.abort();
      stopTimer();
      stopHttpsTimer();
      httpsStop.abort();
      await httpsWork;
      await stopTls();
      clearReturn(home, httpsOrigin);
      await engineReading;
      fileStop.abort();
      backupStop.abort();
      await Promise.allSettled([...backupWork]);
      await backupBoard.signin?.run.end();
      await backupBoard.signin?.finished;
      for (const server of servers) await stopServer(server);
      await Promise.allSettled([...fileWork]);
      await ticking;
      await running;
    },
  };
}

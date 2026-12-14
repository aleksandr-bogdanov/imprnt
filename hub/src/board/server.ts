import { householdName } from "../chat/names.ts";
import { NO_SERVER_LIMIT, boundedBody, tooLarge } from "./body.ts";
import { FileChannel, fileSockets } from "../workers/transfer.ts";
import { keepGaps, flushGaps } from "../text/gaps.ts";
import { personServer } from "../chat/servers.ts";
import { asJob, endLeft, stopAsked } from "../chat/jobs.ts";
import { clearReturn, publishReturn } from "../tools/return-address.ts";
import { askEngineInstall, inspectEngines } from "../engines/install.ts";
import { engineOffers, type EngineConfirmation } from "./engine-install.ts";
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
import { addPreset, setRoom, modelsOf, presetProblem, removePreset, setHousehold, setLines, setLogin, setPerson, setPrice, setTool, type Agents, type Changed, type Preset } from "../engines/presets.ts";
import { effortUnlisted } from "../engines/efforts.ts";
import { readSettings, saveAgents, saveSettings, SETTING_KEYS, SETTINGS, underSettingsLock, type SettingKey } from "../settings/settings.ts";
import { answers, connect } from "../store/postgres.ts";
import { gapCount, history, HISTORY_PAGE, lastCheck, machineReports, markSeen, raiseWarning, warnings, warningKey, type Said, type Warning } from "../store/store.ts";
import type { Tailscale } from "../tailscale.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { asset, t, type Page } from "./html.ts";
import { LINE_TYPES, QUIET, QUIET_EXAMPLE } from "../chat/posts.ts";
import { downloadsOf } from "../voice/media.ts";
import { heldMessages } from "../messages/messages.ts";
import { chatButtons, chatData, chatHeadPresses, chatHistory, chatPress as chatAction, chatsData, chatSetupSection, chatsPage, costOf, costWords, spendSince, stopFromBoard, stopTurns } from "./chats.ts";
import { workerData, workerPage, workersData, workersPage } from "./workers.ts";
import { stopWorker } from "../workers/workers.ts";
import { finishCouncil, stopCouncil } from "../councils/councils.ts";
import { setCouncils } from "../councils/board.ts";
import { FILE_HEADERS, workerFileIn, workerFileOut } from "../workers/files.ts";
import { chatPage, dashboardsPage, emptyPage, emptyPageWith, LIMITS, notFoundPage, settingsPage, statusPage, type ChatView, type PersonRow, type SettingsView, type StatusData } from "./pages.ts";
import { AFTER_ANSWER, DETAILS, WHILE_WORKING, machineSlots } from "../settings/settings.ts";
import { inTouch } from "../chat/cards.ts";
import { addPersonSection, machineCards, machinePress, machinesSection, personPress, renamePress, type Pressed } from "./machines.ts";
import { slotsPart } from "./slots.ts";
import { askToJoin, expirePendingJoins, joinState } from "../machines/join.ts";
import { keyHash } from "../machines/machines.ts";
import { joinedTo } from "../machines/joined.ts";
import { fileFor } from "../machines/files.ts";
import type { VaultCopies } from "../machines/vault-copies.ts";
import { syncedCopies } from "../sync/copies.ts";
import { providerPage, providerPress, providersSection } from "../logins/board.ts";
import { codeFor } from "../logins/command.ts";
import { filesCaller, filesEndpoint, filesRoute, forgetAnswers, gitEndpoint, sweepGitFiles } from "../sync/serve.ts";
import { askSyncNow } from "../sync/requests.ts";
import { recoveryProof, keysFor, keysOf } from "../backup/keys.ts";
import { readingFor, rejoinFor } from "../backup/restore.ts";
import { yandexLink } from "../backup/destinations.ts";
import { backupPage, backupPress, type BackupBoard } from "../backup/board.ts";
import type { BackupDeps } from "../backup/copy.ts";
import { runInstall, type Runner } from "../runner.ts";
import { said as sayOf } from "../text/said.ts";
import { chatToolsSection, resultPage, toolCallback, toolPress, toolsPage, toolsSection } from "../tools/board.ts";
import { retireUnbound, signInFor, tokenFor, toolsOf } from "../tools/logins.ts";
import { changeRules, rulesPage } from "../zone/board.ts";
import { pluginPeople, pluginsPage, pressPlugins } from "../plugins/board.ts";
import { currentRules } from "../zone/rules.ts";
import { pressFix } from "../repair/fix.ts";
import { allFrames, frame, FRAMED, grafanaUp, messageLink, newVersionQuestions } from "../grafana/board.ts";
import { answerNewVersion, apiOf, grafanaAt, grafanaUrl, installGrafana, type GrafanaDeps } from "../grafana/grafana.ts";
import { dockerStartup } from "../grafana/startup.ts";
import { DOCKER_INSTALL, DOCKER_NAME, DOCKER_START } from "../grafana/docker.ts";
import { installCommandRefusal } from "../install-command.ts";
import { shownTime } from "../chat/turns.ts";
import { secretPress, secretsPage, type SecretsView } from "../secrets/board.ts";
import { handOut } from "../secrets/handover.ts";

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
function presetOfForm(text: (name: string) => string): Partial<Preset> {
  const p: Record<string, unknown> = {};
  for (const k of ["engine", "model", "provider", "effort", "pays", "key", "description"]) if (text(k)) p[k] = text(k);
  // A plan preset's three lines (LG14), kept as typed when they are no whole number, and refused as such.
  for (const k of ["background", "notice", "hold"]) if (text(k)) p[k] = /^\d+$/.test(text(k)) ? Number(text(k)) : text(k);
  const models = text("models").split(",").map((m) => m.trim()).filter(Boolean);
  if (models.length) p.models = models;
  // Room is a number of tokens; what is typed that is no whole number is kept as typed, and refused as no room.
  const room = text("room").replace(/[\s,_]/g, "");
  if (room) p.room = /^\d+$/.test(room) ? Number(room) : (room as unknown as number);
  // Whether its model sees images (VN20).
  if (text("images")) p.images = true;
  return p as Partial<Preset>;
}

export async function startBoard(deps: BoardDeps): Promise<Board> {
  const { home, clock, machine, log } = deps;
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
  const missing = (path?: string) => { const page = pageOf(); return html(notFoundPage(page, path), page, 404); };
  const grafanaDepsOf = (q: SQL): GrafanaDeps => ({ home, sql: q, clock, machine, programs: deps.programs, tailscale: deps.tailscale, ...deps.grafana });

  /** What Status showed last, which Check again answers with, so the press waits on nothing (BD17). */
  let held: Omit<StatusData, "now" | "running" | "failed" | "pressed"> | null = null;
  const status = async (notice?: Line, cursor?: string | null, done = false) => {
    const [stamp, id] = (cursor ?? "").split("~");
    const before = stamp && id && /^\d+$/.test(id) && Number.isSafeInteger(Number(id)) && Number.isFinite(Date.parse(stamp)) ? { at: stamp, id: Number(id) } : null;
    const current = readSettings(home.settings);
    const settings = current.settings;
    const { at: checked, stored } = await lastEnded();
    if (!running && olderThan(checked, settings.freshCheckAfter)) startCheck();
    const page = pageOf();
    // A page of older history reads itself again where it is, not back at the newest (BD17).
    if (before) page.refreshTo = `/?history=${encodeURIComponent(cursor!)}`;
    // One connection for the whole page: everything it shows from the store, or nothing when the store does not answer.
    const store = await read(async (q) => {
      await flushGaps(home, q);
      const since = spendSince(clock.now(), settings.spendPeriod);
      const chats = await q`select id, name from chats order by id` as { id: number; name: string }[];
      const costs = [];
      for (const c of chats) { const cost = await costOf(q, c.id, since); costs.push({ id: c.id, chat: c.name, words: costWords(page, cost), sum: cost.sum, plan: cost.plan }); }
      const cutOff = await q`select distinct c.id, c.name from questions k join chats c on c.id = k.chat where k.kind = 'cut-off' and k.state = 'open' order by c.id` as { id: number; name: string }[];
      const sendAgain = Object.fromEntries((await q`select machine, send_again_after from in_touch` as { machine: string; send_again_after: number }[]).map((r) => [r.machine, r.send_again_after]));
      const providers = await providersSection(q, page, readSettings(home.settings), machine, clock.now());
      // Each person's tool logins follow the providers, when any person has a tool that signs in or takes a key (LG38 LG41).
      const tools = toolsOf(readSettings(home.settings).agents).length ? await toolsSection(q, page, readSettings(home.settings), home) : "";
      // Each failed backup action's Retry, named by the warning it belongs to, as the Backup page names it (BK21).
      const retries = Object.fromEntries((await q`select machine, work, attempt, case when action = '' then work else work || ':' || action end as subject from backup_work where attempt is not null` as { machine: string; work: string; attempt: string; subject: string }[])
        .map((r) => [`${r.machine}/backup-failed:${r.subject}`, { machine: r.machine, work: r.work, attempt: r.attempt }]));
      const reports = await machineReports(q);
      const touch: Record<string, boolean> = {};
      for (const r of reports) touch[r.machine] = await inTouch(q, r.machine, machine, clock.now());
      return { warnings: await warnings(q), reports, history: await history(q, clock.now(), before, settings.logLevel), gaps: await gapCount(q), costs, cutOff, sendAgain, providers, tools, retries, touch };
    });
    // While the database does not answer, the check's findings cannot be stored: Status shows them as the check found
    // them, until the store holds a newer check, run here or anywhere, whose warnings are the current ones (X19).
    const shown = [...(store?.warnings ?? [])];
    if (last && !last.recorded && !(stored && stored > last.endedAt)) {
      const keys = new Set(shown.map((w) => w.key));
      for (const f of last.findings) {
        const key = warningKey(machine, f.kind, f.subject);
        if (!keys.has(key)) shown.push({ ...f, key, machine, raisedAt: last.endedAt, checkedAt: last.endedAt });
      }
    }
    held = {
      machine, lastChecked: checked, warnings: shown, warningsUnread: store === undefined,
      reports: store?.reports, history: store?.history.slice(0, HISTORY_PAGE), historyNext: store && store.history.length > HISTORY_PAGE ? `${store.history[HISTORY_PAGE - 1]!.stamp}~${store.history[HISTORY_PAGE - 1]!.id}` : undefined, ...(store ? { costs: store.costs, cutOff: store.cutOff, sendAgain: store.sendAgain, providers: store.providers, tools: store.tools, retries: store.retries, inTouch: store.touch } : {}),
      maxWorking: Object.fromEntries((store?.reports ?? []).map((r) => [r.machine, machineSlots(current, r.machine).maxWorking])), period: line("periodDays", { days: settings.spendPeriod }),
      logLevel: settings.logLevel, freshMinutes: settings.freshCheckAfter, gapsBefore: store?.gaps, settingsVersion: current.version,
    };
    // Grafana's Today framed, and the new versions of changed dashboards asked once, beside the warnings (GF09 GF22).
    const at = up;
    const asks = at ? (await read((q) => newVersionQuestions(q, page))) ?? "" : "";
    if (at) page.charts = frame(page, at, FRAMED.status);
    return html(statusPage(page, { ...held, asks, now: clock.now(), running: running !== null, failed: last !== null && !last.finished && !(stored && stored > last.endedAt), pressed: false, ...(notice ? { notice, done } : {}) }), page);
  };
  /** Check again: the check starts in the background and the answer is drawn from what the Board holds, reading nothing. */
  const pressed = () => {
    startCheck();
    const page = pageOf();
    const settings = readSettings(home.settings).settings;
    const data: StatusData = {
      ...(held ?? { machine, lastChecked: lastFinished, warningsUnread: false, logLevel: settings.logLevel, freshMinutes: settings.freshCheckAfter, topOnly: true }),
      now: clock.now(), running: true, failed: false, pressed: true,
    };
    const body = statusPage(page, data);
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
  const settingsView = async (extra: Partial<SettingsView> = {}, pressed: Pressed = null, confirm?: EngineConfirmation) => {
    const r = readSettings(home.settings);
    const page = pageOf();
    const people = await read((q) => q`select id, name, quiet, important, zone_join, ack_limit, start_limit, step_limit, delivery_limit, transcribe_limit from people order by id` as Promise<PersonRow[]>);
    if (people) for (const person of people) {
      const server = await read(q => personServer(q, person.id));
      if (server) person.server_name = (await read(q => q`select name from discord_servers where id = ${server}`))?.[0]?.name ?? null;
    }
    const cards = await read((q) => machineCards(q, clock.now(), r.settings.goneAfter));
    // Each machine's working chats on its card (SL10 SL28).
    const slots = await read(async (q) => new Map(await Promise.all((cards ?? []).filter((c) => c.row.state === "joined")
      .map(async (c) => [c.row.machine, await slotsPart(q, page, r, c.row.machine, c.row.name, clock.now(), pressed?.kept)] as [string, string]))));
    // The secret store has its own page, reached from the Settings page's index (SE12).
    const machines = machinesSection(page, cards, pressed?.preview, slots, extra.press) + addPersonSection(page);
    if (!engineStop.signal.aborted && !engineReading && engineSettings !== r.version) {
      engineReading = read(async (sql) => {
        const stop = new AbortController();
        const signal = AbortSignal.any([engineStop.signal, stop.signal]);
        await asJob(sql, { chat: null, kind: "engine-check", label: line("checkingNow"), machine, at: clock.now(), holder: "board" }, stop, async () => {
          await inspectEngines({ ...deps, sql, signal });
          if (!signal.aborted) engineSettings = r.version;
        }, () => clock.now());
      }).finally(() => { engineReading = null; });
    }
    const offers = await read(sql => engineOffers(sql, page, [...new Set(r.agents.presets.map(p => p.engine))], confirm));
    // A household setup may run on any machine: the lists of the engine versions its machines run, never another's, as
    // `householdVersions` reads them (EN25).
    const efforts = await read(async sql => await sql`with v as (select e.engine, e.version from machines m join engine_programs e on e.machine = m.machine
                                                                 where m.state = 'joined' and e.version is not null)
      select distinct l.engine, jsonb_array_elements_text(l.efforts) as effort from model_efforts l
      where l.version in (select v.version from v where v.engine = l.engine) or (l.version = '' and not exists (select 1 from v where v.engine = l.engine))
      order by l.engine, effort` as { engine: string; effort: string }[]);
    return html(settingsPage(page, { efforts, engineOffers: offers, settings: r.settings, agents: r.agents, version: r.version, copy: r.copy, people, extra: machines,
      machines: cards?.filter((c) => c.row.state === "joined").map((c) => ({ machine: c.row.machine, name: c.row.name })), ...extra }), page);
  };
  /** Where on Settings a press returns to: its route, the person or machine it named, and the group whose Save it was. */
  const pressOf = (path: string, form: { get(name: string): unknown }) => {
    const text = (name: string) => { const v = form.get(name); return typeof v === "string" && v ? v : undefined; };
    return { action: path, person: text("person"), machine: text("machine"), group: text("at") };
  };
  const typedOf = (form: { get(name: string): unknown }) => {
    const typed: Partial<Record<SettingKey, string>> = {};
    for (const key of SETTING_KEYS) {
      const v = form.get(key);
      if (typeof v === "string" && SETTINGS[key].where === "board") typed[key] = v;
    }
    return typed;
  };

  /** A chat's page, from the store; not found for a chat that is not there. */
  const chatView = async (id: number, notice?: ReturnType<typeof line>, before: number | null = null, typed?: { compaction?: string }) => {
    const r = readSettings(home.settings);
    const rows = await read(async (q) => ({ view: (await q`select c.id, c.name, c.while_working, c.after_answer, c.detail from chats c where c.id = ${id}` as ChatView[])
      .map((v) => ({ ...v, running: false })), data: await chatData(q, id, before, r.settings, clock.now()) }));
    if (rows === undefined) { const page = pageOf(); return html(emptyPage(page, "navChats", "storeUnreadable"), page); }
    if (!rows.view[0] || !rows.data) return missing();
    // The chat's downloads still being tried (VN35).
    const downloads = await read((q) => downloadsOf(q, id));
    const page = pageOf();
    const d = { ...rows.data, ...(typed?.compaction !== undefined ? { compactionTyped: typed.compaction } : {}) };
    // The state of the chat's tools that sign in or take a key, beside its MCP list (LG38).
    const tools = await read((q) => chatToolsSection(q, page, r, home, Number(d.chat.person))) ?? "";
    // Stop is offered for the same running turns it stops (BD59).
    const view: ChatView = { ...rows.view[0], running: d.running, ...(notice ? { notice } : {}), before: chatSetupSection(page, home, deps.programs, r.agents, r.settings, d) + tools + chatButtons(page, d), after: chatHistory(page, d), head: chatHeadPresses(page, d), ...(downloads ? { downloads } : {}) };
    const at = up;
    // Narrowed to the chat as the charts name it (GF07).
    if (at) page.charts = frame(page, at, FRAMED.chat, { chat: householdName(d.chat, d.chat.person_name) });
    return html(chatPage(page, view, r.settings), page);
  };

  /** A worker's own page, from the store (WK17). */
  const workerView = async (id: number, notice?: ReturnType<typeof line>) => {
    const w = await read((q) => workerData(q, id));
    const page = pageOf();
    if (w === undefined) return html(emptyPage(page, "navWorkers", "workersUnreadable"), page);
    if (w === null) return missing(`/workers/${id}`);
    return html(workerPage(page, w, readSettings(home.settings).agents, notice), page);
  };

  /** The Secrets page, from the store (SE12). */
  const secretsView = async (v: SecretsView = {}) => {
    const page = pageOf();
    const body = await read((q) => secretsPage(q, page, home, readSettings(home.settings), machine, v));
    return html(body ?? emptyPage(page, "secretsHeading", "storeUnreadable"), page);
  };

  /** A provider's page, from the store; not found for a provider the settings do not set up (LG10 LG20). */
  const providerView = async (id: string, notice?: string) => {
    const page = pageOf();
    const at = up;
    if (at) page.charts = frame(page, at, FRAMED.provider);
    const body = await read((q) => providerPage(q, page, readSettings(home.settings), machine, id, clock.now(), notice));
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
    if (!own(request.headers.get("host")) || fromAnotherSite(request)) return missing();
    const networkRequest = request;
    const path = new URL(request.url).pathname;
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
        const open = new URL(request.url).searchParams.get("finished") === "1";
        return html(rows === undefined ? emptyPage(page, "navWorkers", "workersUnreadable") : workersPage(page, rows, readSettings(home.settings).agents, undefined, open), page);
      }
      if (path === "/backup") {
        // The Backup page, with the files of the copy picked, if any (BK15).
        const page = pageOf();
        const picked = new URL(request.url).searchParams.get("copy");
        const body = await ownedBackup(request, (q, signal) => backupPage(page, backupDeps(q), { signin: backupBoard.signin, ...(picked && /^\d+$/.test(picked) ? { copy: Number(picked), history: new URL(request.url).searchParams.get("history") === "1" } : {}) }, signal));
        return html(body ?? emptyPage(page, "navBackup", "storeUnreadable"), page);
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
      if (path === "/settings") return settingsView();
      // The secret store's list (SE12).
      if (path === "/secrets") return await secretsView();
      // The zone's rules, changed only here (SZ07).
      if (path === "/zone") { const page = pageOf(); return html(rulesPage(page, (await read((q) => currentRules(home, q))) ?? null), page); }
      // Each person's Hub plugins and their switches (PL01 PL06 PL22).
      if (path === "/plugins") { const page = pageOf(); return html(pluginsPage(page, home, await read((q) => pluginPeople(q))), page); }
      if (path === "/chats") {
        const chats = await read((q) => chatsData(q, clock.now()));
        const held = await read((q) => heldMessages(q));
        const page = pageOf();
        const r = readSettings(home.settings);
        return html(chats === undefined ? emptyPage(page, "navChats", "storeUnreadable") : chatsPage(page, chats, r.agents, held ?? [], r.settings.timeZone), page);
      }
      if (path === "/tools/callback") {
        // The browser back from a tool's own sign-in, sent on to a clean result page once handled (LG30).
        // A callback the store could not handle is sent on all the same, so its code and state never stay in the address.
        const to = await read((q) => toolCallback(q, home, readSettings(home.settings), clock, new URL(request.url)));
        return new Response(null, { status: 303, headers: { location: to ?? resultPage(line("storeUnreadable")), "x-frame-options": "DENY" } });
      }
      if (path === "/tools") {
        // The tool logins, with what a sign-in that came back did (LG30 LG38).
        const page = pageOf();
        const r = readSettings(home.settings);
        const body = await read((q) => toolsPage(q, page, r, home, undefined, new URL(request.url).searchParams.get("done")));
        return html(body ?? emptyPage(page, "toolsHeading", "storeUnreadable"), page);
      }
      const provider = path.match(/^\/providers\/([a-z0-9._-]+)$/i);
      if (provider) return await providerView(provider[1]!);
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
      return await status(line(asked ? "statusSyncAsked" : "storeUnreadable"));
    }
    const form = await request.formData();
    // A provider's Log in, Cancel or pasted code (LG03 LG05 LG06).
    const press = path.match(/^\/providers\/([a-z0-9._-]+)\/(login|cancel|code)$/i);
    if (press) {
      const said = await read((q) => providerPress(q, home, readSettings(home.settings), machine, press[1]!, press[2]!, form, clock.now()));
      if (said === undefined) return await providerView(press[1]!, line("storeUnreadable"));
      if (said === null) return missing();
      return await providerView(press[1]!, said);
    }
    // A secret's Set, Change, Show or Remove (SE06 SE13 SE14 SE15).
    const secret = path.match(/^\/secrets\/(set|show|remove)$/);
    if (secret) {
      const v = await read((q) => secretPress(q, home, readSettings(home.settings), machine, clock, secret[1]!, form));
      if (v === undefined) return await secretsView({ notice: line("storeUnreadable") });
      if (v === null) return missing();
      if (v.notice && secret[1] !== "show") log.write("info", "logSettingsSaved", { settings: v.notice });
      return await secretsView(v);
    }
    // A tool's Log in, Change, Cancel or key (LG30 LG41 LG06 LG33).
    const tool = path.match(/^\/tools\/(login|change|cancel|key)$/);
    if (tool) {
      const page = pageOf();
      const r = readSettings(home.settings);
      const said = await read((q) => toolPress(q, r, home, machine, clock, tool[1]!, form));
      if (said === null) return missing();
      const body = await read((q) => toolsPage(q, page, r, home, said ?? undefined));
      return html(body ?? emptyPage(page, "toolsHeading", "storeUnreadable"), page);
    }
    const backup = path.match(/^\/backup\/(setup|yandex|yandex-done|now|recovery|retry|ticks|settings|restore)$/);
    if (backup) {
      const page = pageOf();
      const body = await ownedBackup(request, async (q, signal) => {
        const pressed = await backupPress(backupDeps(q), backupBoard, backup[1]!, form, signal);
        return pressed === null ? null : await backupPage(page, backupDeps(q), { ...pressed, signin: backupBoard.signin }, signal);
      });
      if (body === null) return missing();
      return html(body ?? emptyPage(page, "navBackup", "storeUnreadable"), page);
    }
    if (path === "/grafana/new-version") {
      // Yes or No on a new version of a dashboard somebody changed (GF22).
      const at = grafanaAt(home);
      const uid = form.get("uid");
      const version = form.get("version");
      if (!at || typeof uid !== "string" || typeof version !== "string") return missing();
      const done = await read(async (q) => { const g = grafanaDepsOf(q); const api = await apiOf(g, at); return api !== null && await answerNewVersion(g, api, uid, version, form.get("answer") === "yes"); });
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
        // Only sudo's own word that a password is required makes it the admin password's, which only a person at that
        // machine can give: one warning that says so, until Docker is there (SR16), and a gap line naming the command to
        // run by hand there (GF01). Any other failure is said by its own cause, in plain words, with no command (X03).
        const admin: Said = { key: "repairAdmin", slots: { Machine: machine, program: { key: "programDocker" } } };
        if (failed === "admin") await read((q) => raiseWarning(q, machine, { kind: "needs-admin", subject: DOCKER_NAME, what: admin, todo: { key: "repairNoTodo" }, facts: [] }, clock.now()));
        return await status(failed === "admin" ? installCommandRefusal(byHand, false)! : failed === "agent" ? line("repairDockerLoginItem", { Machine: machine })
          : line("repairDockerFailed", { Machine: machine, cause: line(failed === "missing" ? "repairCauseInstallerMissing" : "repairCauseInstallerFailed") }));
      }
      await read((q) => installGrafana(grafanaDepsOf(q)));
      return await status();
    }
    if (path === "/fix") {
      // Fix with an agent: the plan is made on the main machine and asked in a chat with Yes (SR20 SR21).
      const key = form.get("key");
      const done = typeof key === "string" && (await read((q) => pressFix(q, key, clock.now())));
      return done ? await status(line("repairFixAsked")) : missing();
    }
    if (path === "/seen") {
      const key = form.get("key");
      const done = typeof key === "string" && (await read((q) => markSeen(q, key, clock.now())));
      if (done) return await status(line("statusSeenDone"));
      // A Seen pressed again on a page from before the first: the warning it names is already gone.
      const gone = typeof key === "string" && (await read(async (q) => !(await q`select 1 from warnings where key = ${key}`).length));
      return gone ? await status(line("statusSeenAlready")) : missing();
    }
    if (path === "/settings") {
      const typed = typedOf(form);
      const press = pressOf(path, form);
      // The one writer, under the settings' lock in the store: with no store to hold it, nothing is saved.
      const saved = await read((q) => underSettingsLock(q, () => saveSettings(home.settings, typed, String(form.get("version") ?? ""))));
      if (saved === undefined) return settingsView({ notice: line("settingsNoStore"), typed, press });
      if (saved.ok) {
        if (saved.changed.length) log.write("info", "logSettingsSaved", { settings: saved.changed.map((k) => line(SETTINGS[k].label)).join(", ") });
        return settingsView({ notice: line("settingsSaved"), changed: saved.changed, press });
      }
      return settingsView({ notice: saved.line, typed, stale: saved.why === "stale", press });
    }
    if (path === "/settings/current") {
      const action = form.get("draft-action");
      const fields = Object.fromEntries([...form.entries()].filter(([k, v]) => k.startsWith("draft-") && k !== "draft-action" && typeof v === "string").map(([k, v]) => [k.slice(6), String(v)]));
      return settingsView({ typed: typedOf(form), current: true, ...(typeof action === "string" && action.startsWith("/presets/") ? { presetDraft: { action, fields } } : {}) });
    }
    if (path === "/zone") {
      const page = pageOf();
      const o = await read((q) => changeRules({ home, sql: q, programs: deps.programs, machine, clock }, { text: String(form.get("text") ?? ""), language: String(form.get("language") ?? ""), yes: form.get("yes") === "yes", version: String(form.get("version") ?? "") }));
      return o === undefined ? html(emptyPage(page, "zoneRulesHeading", "storeUnreadable"), page) : html(rulesPage(page, null, o), page);
    }
    if (path === "/plugins/save" || path === "/plugins/switch") {
      const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? (name === "text" ? v.replace(/\r\n/g, "\n").trim() : v.trim()) : ""; };
      const said = await read((q) => pressPlugins(q, home, path, text));
      if (said === null) return missing();
      if (said !== undefined) log.write("info", "logAgentsSaved", { what: said });
      const page = pageOf();
      // A new plugin's refused save comes back with what was typed, in its open form.
      const typed = path === "/plugins/save" && text("fresh") === "yes" && said !== line("pluginSaved", { name: text("name") })
        ? { person: text("person"), name: text("name"), kind: text("kind"), text: text("text") } : undefined;
      return html(pluginsPage(page, home, await read((q) => pluginPeople(q)), said ?? line("settingsNoStore"), typed), page);
    }
    if (path === "/machines/send-again") {
      // A machine's Send again after, whole seconds (CT02).
      const typed = String(form.get("seconds") ?? "").trim();
      const bad = line("settingsBad", { setting: line("machineSendAgain"), reason: line("badSeconds", { min: 1, max: 3600 }) });
      if (!/^\d+$/.test(typed) || Number(typed) < 1 || Number(typed) > 3600) return await status(bad);
      // A machine not heard from yet is kept as not in touch: its time is none of its own.
      const saved = await read((q) => q`insert into in_touch (machine, at, send_again_after) values (${String(form.get("machine") ?? "")}, to_timestamp(0), ${Number(typed)})
                                         on conflict (machine) do update set send_again_after = excluded.send_again_after returning machine`);
      if (saved === undefined) return await status(line("settingsNoStore"));
      log.write("info", "logSettingsSaved", { settings: line("machineSendAgain") });
      return await status(line("statusSendAgainSaved", { machine: String(form.get("machine") ?? ""), seconds: Number(typed) }), undefined, true);
    }
    const machinesAct = path.match(/^\/machines\/(yes|remove-pending|name|update|retire|gone|gone-preview|retire-gone|slots|slots-use)$/);
    if (machinesAct) {
      const pressed = await read((q) => machinePress({ home, sql: q, clock, machine, vaultCopies: deps.vaultCopies ?? syncedCopies(home, deps.programs, clock) }, machinesAct[1]!, form));
      const press = pressOf(path, form);
      if (pressed === undefined) return settingsView({ notice: line("settingsNoStore"), press });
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
      const r = await read((q) => personPress({ home, sql: q, clock, machine, programs: deps.programs }, form));
      return settingsView({ notice: r?.said ?? line("settingsNoStore"), press: { ...pressOf(path, form), accounts: String(form.get("accounts") ?? ""), name: r?.name ?? String(form.get("name") ?? ""), vault: String(form.get("vault") ?? "") } });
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
      const quiet = String(form.get("quiet") ?? "").trim();
      const kinds = new Set(LINE_TYPES.map(([k]) => k as string));
      const important = form.getAll("important").map(String).filter((k) => kinds.has(k));
      const press = pressOf(path, form);
      // A refusal keeps every field as typed; the kinds of line are many values of one name, kept one per line.
      const draft = { action: path, fields: { person: String(form.get("person") ?? ""), quiet: String(form.get("quiet") ?? ""), important: form.getAll("important").map(String).join("\n"),
        ...Object.fromEntries(LIMITS.map(([name]) => [name, String(form.get(name) ?? "")])) } };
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
      if (done === undefined) return html(emptyPage(page, "navWorkers", "workersUnreadable"), page);
      const rows = await read((q) => workersData(q));
      return html(rows === undefined ? emptyPage(page, "navWorkers", "workersUnreadable") : workersPage(page, rows, readSettings(home.settings).agents, line(done ? (council[2] === "stop" ? "councilBoardStopped" : "councilBoardFinished") : council[2] === "stop" ? "jobStopNotSent" : "councilFinishNotStarted")), page);
    }
    // A worker's, a council's or a move's Stop or Cancel: the job stops as if its chat stopped it (BD52 BD53 BD55).
    const job = path.match(/^\/jobs\/(\d+)\/stop$/);
    if (job) {
      const result = await read(async (q) => {
        const r = (await q`select chat, worker from jobs where id = ${Number(job[1])}` as { chat: number; worker: number | null }[])[0];
        if (!r) return null;
        // A job is one attempt. A stale page still stops its worker after that attempt returned to Waiting.
        const stopped = r.worker !== null ? await stopWorker(q, Number(r.worker), "board", clock.now()) : await stopFromBoard(q, Number(job[1]));
        return { chat: r.chat, stopped };
      });
      if (!result) return missing();
      return await chatView(Number(result.chat), line(result.stopped ? "jobStopSent" : "jobStopNotSent"));
    }
    const act = path.match(/^\/chats\/(\d+)\/(reopen|compact|reconnect|pause|resume|restart|compaction|setup|kept)$/);
    if (act) {
      const said = await read((q) => chatAction(q, home, Number(act[1]), act[2]!, form, clock.now()));
      if (said === undefined) return await chatView(Number(act[1]), line("storeUnreadable"));
      if (said === null) return missing();
      log.write("info", "logSettingsSaved", { settings: said });
      // A compaction typed is shown again, so a refused one can be corrected rather than typed anew.
      return await chatView(Number(act[1]), said, null, act[2] === "compaction" ? { compaction: String(form.get("compaction") ?? "") } : undefined);
    }
    const chatPress = path.match(/^\/chats\/(\d+)\/(progress|stop)$/);
    if (chatPress) {
      const id = Number(chatPress[1]);
      if (chatPress[2] === "stop") {
        // Stop for the chat's running turn, its brief's, background work's and a handover's too, and for a chat whose
        // card has no button, as with Reaction only (PC30 BD59): the turn's machine ends it through its job.
        const done = await read((q) => stopTurns(q, id));
        if (done === undefined) return await chatView(id, line("storeUnreadable"));
        return await chatView(id, line(done ? "chatStopSent" : "jobStopNotSent"));
      }
      // A chat's own choices, or the default for an empty one (PC20), stored with the chat and read at its card's next edit (PC21).
      const pick = (name: string, choices: readonly string[]) => { const v = String(form.get(name) ?? ""); return choices.includes(v) ? v : null; };
      const saved = await read((q) => q`update chats set while_working = ${pick("whileWorking", WHILE_WORKING)}, after_answer = ${pick("afterAnswer", AFTER_ANSWER)},
                                          detail = ${pick("detail", DETAILS)} where id = ${id} returning id`);
      if (saved === undefined) return await chatView(id, line("storeUnreadable"));
      if (!saved.length) return missing();
      log.write("info", "logSettingsSaved", { settings: line("chatProgressHeading") });
      return await chatView(id, line("settingsSaved"));
    }
    if (path === "/engine-install") {
      const target = { machine: String(form.get("machine") ?? ""), engine: String(form.get("engine") ?? "") };
      if (form.get("answer") === "yes") {
        await read(q => askEngineInstall(q, home, target.machine, target.engine));
      }
      return settingsView({}, null, form.get("answer") === "preview" ? target : undefined);
    }
    if (path.startsWith("/presets/")) {
      const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? v.trim() : ""; };
      const people = await read((q) => q`select id, name from people` as Promise<{ id: number; name: string }[]>);
      const names = Object.fromEntries((people ?? []).map((p) => [String(p.id), p.name]));
      // A new setup on an effort its engine's latest list for one of its models lacks is refused in the engine's terms (EN25).
      const adding = path === "/presets/add" ? presetOfForm(text) : null;
      const unlisted = adding && !presetProblem(adding) ? await read((q) => effortUnlisted(q, adding as Preset, modelsOf(adding as Preset))) : null;
      const changes: Record<string, (a: Agents) => Changed> = {
        "/presets/add": (a) => unlisted ? { refused: line("presetNotAdded", { reason: unlisted }) } : addPreset(a, adding),
        "/presets/room": (a) => setRoom(a, text("preset"), text("room")),
        "/presets/remove": (a) => removePreset(a, text("preset"), names),
        "/presets/household": (a) => setHousehold(a, text("preset") || null),
        "/presets/person": (a) => setPerson(a, text("person"), { preset: text("preset"), model: text("model"), machine: text("machine"), fallback: text("fallback") }),
        // A person's default council, named councils and default seats (CO07 CO09).
        "/presets/councils": (a) => setCouncils(a, text("person"), { council: text("council"), councils: text("councils"), seats: text("seats") }),
        // Page 208's settings on the Board (X16): a plan preset's three lines, the plan logins, the prices.
        "/presets/lines": (a) => setLines(a, text("preset"), { background: text("background"), notice: text("notice"), hold: text("hold") }),
        "/presets/login": (a) => setLogin(a, { engine: text("engine"), person: text("person"), machines: text("machines"), remove: text("remove") === "yes" }),
        "/presets/price": (a) => setPrice(a, { model: text("model"), input: text("input"), output: text("output"), cached: text("cached"), from: text("from"), remove: text("remove") === "yes" }),
        // A person's tool, its address, and whether it signs in or takes a key (LG30 LG33).
        "/presets/tool": (a) => setTool(a, { person: text("person"), name: text("name"), url: text("url"), login: text("login"), clientId: text("clientId"), scopes: text("scopes"), remove: text("remove") === "yes" }),
      };
      const change = changes[path];
      if (!change) return missing();
      // A person's own default is kept by their id, and only for one of the household's people in the store.
      if ((path === "/presets/person" || path === "/presets/tool" || path === "/presets/councils") && !names[text("person")]) return missing();
      // A tool's login made for an address the saved settings no longer give it is retired under the same lock (LG29).
      const saved = await read((q) => underSettingsLock(q, async (tx) => {
        const done = saveAgents(home.settings, text("version"), change);
        if (done.ok) await retireUnbound(tx, home, readSettings(home.settings).agents, clock.now());
        return done;
      }));
      if (saved === undefined) return settingsView({ notice: line("settingsNoStore"), press: pressOf(path, form) });
      if (saved.ok) log.write("info", "logAgentsSaved", { what: saved.said });
      return settingsView({ notice: saved.ok ? saved.said : saved.line, stale: !saved.ok && saved.why === "stale", press: pressOf(path, form),
        ...(!saved.ok ? { presetDraft: { action: path, fields: Object.fromEntries([["images", ""], ...[...form.entries()].filter(([k, v]) => k !== "version" && typeof v === "string").map(([k, v]) => [k, String(v)])]) } } : {}) });
    }
    return missing();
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

import { PluginRuns } from "../plugins/run.ts";
import type { SQL } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readValue } from "../secrets/store.ts";
import type { Clock } from "../clock.ts";
import type { TurnDeps } from "../engines/driver.ts";
import type { Home } from "../home.ts";
import type { Log } from "../log.ts";
import { readSettings, type Settings } from "../settings/settings.ts";
import { deleteRead } from "../voice/media.ts";
import { copyAgain, dropCopies, dueCopies } from "../machines/files.ts";
import { recognizerFor, type Recognizer } from "../voice/recognizer.ts";
import { dueVoices, transcribeVoice, voiceWindows, type VoiceDeps } from "../voice/transcribe.ts";
import { PlatformError, type ChatApp, type Platform } from "./app.ts";
import { Discord, logRead, snowflakeAt } from "./discord.ts";
import { dueFiles, fetchFile, intake } from "./intake.ts";
import { blocked, chatsToPost, postChat, toGeneral, type ChatRow } from "./posts.ts";
import { Telegram } from "./telegram.ts";
import { shownTime, takeTurn } from "./turns.ts";
import { beat, chatsTyping, chatsWithCards, keepCards, stopsAsked, waitWarnings } from "./cards.ts";
import { handlePress } from "./presses.ts";
import { chatsWithQuestions, expire, keepQuestions } from "./questions.ts";
import type { Harvester } from "./harvest.ts";
import { coreHarvester } from "./harvester.ts";
import { agentRan, dropTombstoned, lifeMachine, lifeMain, topicByHand, type LifeDeps, type Once } from "./lifecycle.ts";
import { compactions } from "./compact.ts";
import { behind, dailyHarvest, harvests } from "./harvesting.ts";
import { loginsHere } from "./setup.ts";
import "./asks.ts";
import "./cutoff-kind.ts";
import { cutChoices, onStart, orphans, retiredGone } from "./cutoff.ts";
import { bootId } from "../machine.ts";
import { endedCodes, endLogins, machineLogins } from "../logins/command.ts";
import { usageLines } from "../logins/lines.ts";
import { toolLogins } from "../tools/logins.ts";
import { chatgptReading } from "../logins/windows.ts";
import { fallbackReturns } from "../logins/fallback.ts";
import { workersTick } from "../workers/workers.ts";
import { chatsWithWorkers, keepWorkers } from "../workers/lines.ts";
import { effortMarksSwept } from "../logins/state.ts";
import { chatsWithCouncils, councilsTick, keepCouncils } from "../councils/councils.ts";
import { Sessions } from "../engines/session.ts";
import { keepSessions } from "./kept.ts";
import { joinsLeft } from "../zone/join.ts";
import { rulesLeft } from "../zone/board.ts";
import { sessionJobs, stopAdopted } from "./jobs.ts";
import { holdStarts, leaveLine, slotsFrom } from "../slots/slots.ts";
import { chatsWithWaits, keepWaits, newWaits } from "../messages/messages.ts";
import { slotsTicker } from "../slots/memory.ts";
import { chatsWithShows, keepShows } from "../secrets/chat.ts";
import type { MemoryProbe } from "../slots/probe.ts";

// The Hub's chats at work: reading Discord and Telegram, the turns, the files and the posts. Every step is one awaitable
// function run on the clock seam, so a test moves time and awaits `idle` instead of sleeping.

/** How long Telegram keeps a bot's unread messages (MS27). */
const TELEGRAM_KEEPS_MS = 24 * 3_600_000;
/** How long one getUpdates waits on the platform, in seconds: the read that makes a message arrive as it is sent (MS29). */
export const TELEGRAM_WAIT_S = 25;

/**
 * How often typing is shown again while a turn is open, so it never lapses: Discord shows it for 10 seconds (Trigger
 * Typing Indicator), Telegram for 5 seconds or less (sendChatAction) (PC01).
 */
const TYPING_MS: Record<Platform, number> = { discord: 8000, telegram: 4000 };
/** The Hub's tick: what is due is looked at once a second (MS29). */
const TICK_MS = 1000;

/** A bot's token, from the secret store on this machine (SE02). */
export const tokenOf = (home: Home, platform: Platform): string | null => readValue(home, `bots/${platform}`)?.trim() ?? null;

/** Where each platform's API is. Nobody changes these: they are the platforms' own (Discord's and Telegram's docs). */
const APIS: Record<Platform, string> = { discord: "https://discord.com/api/v10", telegram: "https://api.telegram.org" };

/**
 * A platform's address. Only with IMPRNT_HUB_FAKES=1 may a file in the home name another, and only one on this machine
 * itself, so a fake platform in a test stands in and no setting can send a bot's token anywhere else (H3's decision 1).
 */
export function apiOf(home: Home, platform: Platform): string {
  if (process.env.IMPRNT_HUB_FAKES !== "1") return APIS[platform];
  const file = join(home.root, FAKE_PLATFORMS);
  const named = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<Record<Platform, string>>)[platform] : undefined;
  return named && /^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(named) ? named.replace(/\/+$/, "") : APIS[platform];
}

/** The file in a home that names the fake platforms' addresses, read only with IMPRNT_HUB_FAKES=1. */
export const FAKE_PLATFORMS = "fake-platforms.json";

export interface Apps { discord?: Discord; telegram?: Telegram }

/** The one way the Hub makes a chat app, at the install and at work alike. */
export function appFor(home: Home, platform: "discord", token: string | (() => string)): Discord;
export function appFor(home: Home, platform: "telegram", token: string | (() => string)): Telegram;
export function appFor(home: Home, platform: Platform, token: string | (() => string)): Discord | Telegram;
export function appFor(home: Home, platform: Platform, token: string | (() => string)): Discord | Telegram {
  return platform === "discord" ? new Discord(apiOf(home, platform), token) : new Telegram(apiOf(home, platform), token);
}

/** The chat apps the household set up at the install. */
export async function openApps(home: Home, sql: SQL): Promise<Apps> {
  const bots = await sql`select platform from bots` as { platform: Platform }[];
  const apps: Apps = {};
  for (const b of bots) {
    const token = tokenOf(home, b.platform);
    if (!token) continue;
    // Each call reads the token from the store: a changed one is used next, and a removed one is none, never the old (SE14 SE15).
    const now = () => tokenOf(home, b.platform) ?? "";
    if (b.platform === "discord") apps.discord = appFor(home, "discord", now);
    else apps.telegram = appFor(home, "telegram", now);
  }
  return apps;
}

export interface ChatsDeps {
  home: Home;
  sql: SQL;
  clock: Clock;
  machine: string;
  log: Log;
  apps: Partial<Record<Platform, ChatApp>>;
  turn: TurnDeps;
  /** Which parts run here: reading and posting on the main machine, turns on the machine a chat runs on (MS10). */
  parts?: { read?: boolean; turns?: boolean; post?: boolean };
  /** The household's one recognizer as the settings choose it (VN03); a test hands the fake. */
  recognizer?: (s: Settings) => Recognizer | null;
  /** What saves a chat's talk to the vault before a compact (CH43 CH49); none can run until the harvest in the Hub is built. */
  harvester?: Harvester;
  /** How this machine measures its memory (SL15 SL26 SL27); without one, nothing is measured and no pressure is read. */
  probe?: MemoryProbe;
}

export type TaskKind = "step" | "turn" | "file" | "read" | "voice";

export interface Chats {
  /** Resolves once every task started so far has ended; with `but`, every one except those kinds. */
  idle(but?: TaskKind[]): Promise<void>;
  /** Stops; with `endTurns`, a test's teardown, no turn is let in and every turn here ends through its driver first. */
  stop(opts?: { endTurns?: boolean }): Promise<void>;
  /**
   * Reconnects one platform's adapter, and nothing else: its reads in flight are cut and made again, Discord's gateway
   * opened again. The turns running here go on (SR34).
   */
  reconnect(platform: Platform): void;
  /** The card loop's pass over one chat's cards, the one way the Hub edits or removes them (SR07). */
  keepCards(chat: number): Promise<void>;
}

export function startChats(given: ChatsDeps): Chats {
  // Every engine run here is this machine's, whose engine version its effort lists and refusals belong to (EN25).
  const deps: ChatsDeps = { ...given, turn: { ...given.turn, machine: given.machine } };
  const { clock, sql } = deps;
  const parts = { read: true, turns: true, post: true, ...deps.parts };
  if (deps.apps.discord instanceof Discord) deps.apps.discord.useScheduler(clock);
  const running = new Map<Promise<unknown>, TaskKind>();
  const busy = new Set<number>();
  // The turns running here, by message, so a Stop pressed for one ends its engine (PC30).
  const turnsHere = new Map<number, AbortController>();
  const typed = new Map<number, number>();
  const ending = new AbortController();
  const abort = new AbortController();
  // Each platform's reads, cut by a reconnect of that platform alone or by the stop (SR34).
  const reads: Record<Platform, AbortController> = { discord: new AbortController(), telegram: new AbortController() };
  const readSignal = (p: Platform) => AbortSignal.any([abort.signal, reads[p].signal]);
  // The kept-running chats' sessions on this machine, one per chat (EN33 SL01).
  const sessions = new Sessions(deps.turn, sessionJobs(sql, deps.machine, clock));
  // The machine that runs the turns counts its slots by its settings, and measures its memory (SL08 SL27).
  if (parts.turns) slotsFrom(deps.machine, deps.home.settings);
  const slotTick = parts.turns && deps.probe ? slotsTicker({
    sql, clock, machine: deps.machine, settingsFile: deps.home.settings, probe: deps.probe, apps: deps.apps,
    signal: abort.signal,
  }) : null;
  const track = <T>(p: Promise<T>, kind: TaskKind = "step"): Promise<T> => {
    const q = p.catch((e) => { deps.log.write("error", "logStepFailed", { reason: String((e as Error)?.message ?? e) }); }) as Promise<unknown>;
    running.set(q, kind);
    void q.finally(() => running.delete(q));
    return p;
  };
  let stopped = false;
  let ticking = false;
  // What runs now, by chat or file, so a slow one is never started twice and holds up nothing else (MS29 MS30).
  const active = new Set<string>();
  let joinedAt = -Infinity;
  const once = (key: string, kind: TaskKind, work: () => Promise<unknown>) => {
    if (active.has(key)) return;
    active.add(key);
    track(work().finally(() => active.delete(key)), kind);
  };
  const settled = async (but: TaskKind[]) => {
    for (;;) {
      const waiting = [...running].filter(([, k]) => !but.includes(k)).map(([p]) => p);
      if (!waiting.length) return;
      await Promise.all(waiting);
    }
  };

  const discordDue = async () => {
    const app = deps.apps.discord;
    if (!app) return;
    const s = readSettings(deps.home.settings).settings;
    const now = clock.now().getTime();
    // A chat being made has no channel yet, and a gone one none any more (CH34 CH37).
    const chats = await sql`select * from chats where platform = 'discord' and place is not null and gone_at is null order by id` as ChatRow[];
    // Side by side: a chat with a message in the last Recent for minutes is read every Fast read, every other one
    // every Slow read (MS29). Each read is stored as soon as it comes, so a slow one holds up no other chat.
    for (const c of chats) {
      if (await blocked(sql, "discord", c.place)) continue;
      const recent = c.last_message_at !== null && now - new Date(c.last_message_at).getTime() < s.recentFor * 60_000;
      const every = (recent ? s.fastRead : s.slowRead) * 1000;
      // Measured from the tick that started the last read, with half a tick to spare: the work before a tick reaches
      // this chat takes a few milliseconds more or less each time, and a read just short of its interval would wait a
      // whole tick more, so 1 s would become 2 s and 5 s 6 s.
      if (c.read_at !== null && now - new Date(c.read_at).getTime() < every - TICK_MS / 2) continue;
      once(`read:${c.id}`, "read", async () => {
        let read;
        // A chat never read starts where it was registered, so what was sent since is all read, page by page (MS27).
        try { read = await app.read(c.place, c.cursor ?? snowflakeAt(new Date(c.added_at)), { signal: readSignal("discord") }); } catch (e) {
          if (!stopped && e instanceof PlatformError && e.status === 404 && e.code === 10003) {
            await sql`update chats set gone_at = ${clock.now()} where id = ${c.id} and place = ${c.place} and gone_at is null and state <> 'deleting'`;
            return;
          }
          if (!stopped) logRead(deps.log, e, clock.now(), String((e as Error).message ?? e));
          return;
        }
        if (!stopped) await intake(deps, "discord", read, c.id, new Date(now));
      });
    }
  };

  const turns = async () => {
    const s = readSettings(deps.home.settings).settings;
    // Only an open chat takes work, and one being made only its starting brief once its agent step starts it (CH61): not
    // one archived, deleted, paused or whose channel is gone, and not while a compact or an engine change waits for its
    // turn or runs its harvest and handover (CH37 CH44 CH49 BD38).
    const chats = await sql`select * from chats c where machine = ${deps.machine} and gone_at is null and not paused
                            and (state = 'open' or (state = 'making' and exists (select 1 from chat_steps s where s.chat = c.id and s.step = 'agent'
                                 and s.state = 'todo' and (s.result->>'starting')::boolean)))
                            and not changing
                            and id in (select chat from messages where (acked_at is null or held is not null or went_with is not null) and outcome is null and answer is null) order by id` as ChatRow[];
    for (const c of chats) {
      // A stopped runtime lets no turn in, also one this pass was about to start.
      if (busy.has(c.id)) continue;
      // A chat the bot lacks a right in takes no turn, so its message holds no place in line from another chat's (SL13).
      if (await blocked(sql, c.platform, c.place)) { await leaveLine(sql, { chat: Number(c.id) }); continue; }
      if (stopped) continue;
      busy.add(c.id);
      // One turn at a time: the chat starts its next one only when this one ends (MS08).
      track((async () => {
        try {
          const outcome = await takeTurn({ sql, clock, machine: deps.machine, log: deps.log, apps: deps.apps, turn: deps.turn, running: turnsHere, ending: ending.signal, sessions }, c, s.fileWait * 1000);
          if (c.state === "making") await agentRan({ sql, apps: deps.apps, clock }, c, outcome);
        }
        finally { busy.delete(c.id); }
      })(), "turn");
    }
  };

  // Nothing of this machine is admitted, a download, a transcription, lifecycle work or a turn, before what its previous
  // process left is known held or over (CT17); a start whose recovery fails tries it again at the next tick.
  // Then the restart that new agents waited for is over (IH29).
  let recovery: Promise<void> | null = parts.turns ? null : Promise.resolve();
  const recovered = () => (recovery ??= onStart(cut).then(() => holdStarts(sql, deps.machine, clock.now(), 0)).catch((e) => { recovery = null; throw e; }));
  const tick = async () => {
    if (ticking || stopped) return;
    ticking = true;
    try {
      await recovered();
      if (parts.read || parts.post) await followTokens();
      if (parts.read) {
        await discordDue();
        // Each download on its own: one that takes long holds up no step and no other file (MS30).
        const files = { sql, clock, log: deps.log, home: deps.home, machine: deps.machine, apps: deps.apps, signal: abort.signal };
        for (const f of await dueFiles(files)) once(`file:${f.id}`, "file", () => fetchFile(files, f));
        // Each voice note's transcription on its own, beside the downloads (VN05), and the delete setting (VN33).
        for (const id of await dueVoices(voices)) once(`voice:${id}`, "voice", () => transcribeVoice(voices, id));
        await voiceWindows(voices);
        await deleteRead(sql, deps.home, readSettings(deps.home.settings).settings, clock.now());
      } else {
        // An added machine's copies of its chats' files: tried again in the background, and removed by the delete setting (IH10).
        const copies = { sql, clock, home: deps.home, machine: deps.machine, apps: deps.apps, signal: abort.signal };
        for (const f of await dueCopies(copies)) once(`file:${f.id}`, "file", () => copyAgain(copies, f));
        await dropCopies(copies, readSettings(deps.home.settings).settings);
      }
      if (parts.turns) {
        for (const id of await stopsAsked(sql, [...turnsHere.keys()])) turnsHere.get(id)?.abort();
        // Turns of this machine with no end known, and not running here, are looked at before any turn starts (CT17).
        await orphans(cut);
        await turns();
        // Each kept-running chat's agent runs before its first message and between messages (SL04 SL05).
        if (!stopped) await keepSessions({ sql, clock, machine: deps.machine, turn: deps.turn, sessions }, (id) => [...busy].some((b) => Number(b) === id), (work) => { track(work); });
        // After the turns and the sessions, so a reading that fails holds up neither (SL15 SL27).
        if (slotTick) await slotTick();
        // The receipts this machine's turns, workers and council seats left in its own home, which only it reads: each
        // file told as admitted work of its chat on this machine (SZ17 X32). The main machine tells them with its posts.
        if (!parts.post) {
          once("zone", "step", async () => {
            const { resumeZoneWork, tellReceipts } = await import("../zone/share.ts");
            await resumeZoneWork({ sql, settingsFile: deps.home.settings, clock });
            await tellReceipts({ sql, clock, home: deps.home, settingsFile: deps.home.settings, programs: deps.turn.programs, machine: deps.machine });
          });
        }
      }
      if (parts.post) {
        for (const id of await chatsToPost(sql)) once(`post:${id}`, "step", () => postChat(post, id));
        // The cards beside the posts, never in their way (PC09), and the questions with their buttons (AP01).
        for (const id of await chatsWithCards(sql)) once(`card:${id}`, "step", () => keepCards(post, id));
        await expire(sql, clock.now());
        for (const id of await chatsWithQuestions(sql)) once(`question:${id}`, "step", () => keepQuestions(post, id));
        // A Show line a chat's agent asked for, and its edit once pressed (SE13).
        for (const id of await chatsWithShows(sql)) once(`show:${id}`, "step", () => keepShows(post, id));
        // Each council's one status message, edited in place (CO23).
        for (const id of await chatsWithCouncils(sql)) once(`council:${id}`, "step", () => keepCouncils(post, id));
        // Each worker's one line, and the alert at its end (WK37 WK38).
        for (const id of await chatsWithWorkers(sql)) once(`worker:${id}`, "step", () => keepWorkers(post, id));
        // A Share or Undo approved and not carried out, such as one a restart cut off, and a vault whose join to the
        // shared notes is still to do (SZ17 SZ20).
        once("zone", "step", async () => {
          const { resumeZoneWork, tellReceipts } = await import("../zone/share.ts");
          await resumeZoneWork({ sql, settingsFile: deps.home.settings, clock, programs: deps.turn.programs });
          // A turn's receipts whose line a restart or a failed store left waiting (SZ17).
          await tellReceipts({ sql, clock, home: deps.home, settingsFile: deps.home.settings, programs: deps.turn.programs, machine: deps.machine });
          // A change of the zone's rules not in every copy yet (SZ07).
          await rulesLeft({ home: deps.home, sql, programs: deps.turn.programs, machine: deps.machine, clock });
          // A join that failed is tried again once a minute, not at every tick.
          if (clock.now().getTime() - joinedAt < 60_000) return;
          joinedAt = clock.now().getTime();
          await joinsLeft({ home: deps.home, programs: deps.turn.programs, bun: deps.turn.hub.bun, sql, machine: deps.machine, clock });
        });
        // Each message to a chat whose machine is off or asleep has its waiting line with Withdraw in the sending chat (AM30).
        await newWaits(post);
        for (const id of await chatsWithWaits(sql)) once(`wait:${id}`, "step", () => keepWaits(post, id));
        await waitWarnings(post);
        await cutChoices(cut);
        const now = clock.now().getTime();
        for (const c of await chatsTyping(sql)) {
          if (now - (typed.get(c.id) ?? -Infinity) < TYPING_MS[c.platform] || (await blocked(sql, c.platform, c.place))) continue;
          typed.set(c.id, now);
          track(deps.apps[c.platform]?.typing(c.place) ?? Promise.resolve());
        }
      }
    } finally { ticking = false; }
  };

  // A post of the bot clears typing in its chat (Bot API: sendChatAction), so while the turn is open it is shown again
  // right after, with no gap (PC01).
  const posted = async (chat: number) => {
    const c = (await chatsTyping(sql, chat))[0];
    if (!c) return;
    typed.set(c.id, clock.now().getTime());
    await deps.apps[c.platform]?.typing(c.place);
  };
  // Telegram tells a bot nothing of a topic deleted by hand, so the first post that finds it gone is how the Hub learns it.
  const placeGone = async (chat: number) => { await sql`update chats set gone_at = ${clock.now()} where id = ${chat} and gone_at is null and state <> 'deleting'`; };
  const post = { sql, clock, apps: deps.apps, log: deps.log, settingsFile: deps.home.settings, machine: deps.machine, posted, placeGone };
  const cut = { sql, clock, machine: deps.machine, apps: deps.apps, settingsFile: deps.home.settings, boot: deps.turn.boot ?? bootId, ending: ending.signal, work: deps.turn.work, programs: deps.turn.programs, bun: deps.turn.hub.bun };
  const life: LifeDeps = { home: deps.home, sql, clock, machine: deps.machine, log: deps.log, apps: deps.apps, turn: deps.turn, harvester: deps.harvester ?? coreHarvester(deps.turn), ending: ending.signal };
  const extras = new PluginRuns({ sql, home: deps.home, clock, machine: deps.machine, log: deps.log, apps: deps.apps, turn: deps.turn, signal: AbortSignal.any([ending.signal, abort.signal]) });
  const mainState = { lastRead: -Infinity };
  const harvestState: { behindAt?: number } = {};
  // A job's stop, a harvest and a handover take the engine's own time, as a turn does.
  const lifeOnce: Once = (key, work) => once(`life:${key}`, "turn", work);
  let living = false;
  let loaded = !(parts.read || parts.post);
  // What this machine can run, as last published: a login that finishes or goes is published at the next tick (EN17 LG02).
  let published: string | null = null;
  const lifeTick = async () => {
    if (living || stopped) return;
    living = true;
    try {
      await recovered();
      // The store as it is loaded: a deleted chat a restore brought back is erased again (CH26).
      if (!loaded) { await dropTombstoned(sql); loaded = true; }
      if (parts.turns) {
        // What this machine can run, for a new chat's preview (EN17).
        const logins = await loginsHere(deps.home, sql, deps.machine);
        if (logins.join("\n") !== published) {
          await sql`insert into in_touch (machine, at, logins) values (${deps.machine}, ${clock.now()}, ${sql.array(logins, "text")})
                    on conflict (machine) do update set logins = excluded.logins`;
          published = logins.join("\n");
        }
        await lifeMachine(life, lifeOnce);
        await compactions(life, lifeOnce);
        // This machine's harvests, one chat at a time across the household (HV01 HV02 HV33).
        await harvests(life, lifeOnce);
        // The plan logins asked of this machine, its ChatGPT plan windows, and its chats back from their fallback (LG04 LG27 EN32).
        await machineLogins({ sql, clock, machine: deps.machine, home: deps.home, programs: deps.turn.programs });
        await chatgptReading({ sql, clock, machine: deps.machine, home: deps.home });
        await fallbackReturns({ sql, clock, machine: deps.machine, home: deps.home });
        // The workers this machine runs, and the files workers made for its chats (WK01 WK12 WK32).
        await workersTick({ sql, clock, machine: deps.machine, home: deps.home, apps: deps.apps, turn: deps.turn, ending: workersEnd }, lifeOnce);
        // The marks of refused efforts no run is held on any more go (EN25).
        await effortMarksSwept({ sql, clock, machine: deps.machine, home: deps.home });
        // The councils of this machine's chats: their answers kept, their news written, what needs the person asked (CO).
        await councilsTick({ sql, clock, machine: deps.machine, home: deps.home, apps: deps.apps, programs: deps.turn.programs, signal: ending.signal });
      }
      if (parts.post) {
        await lifeMain(life, mainState);
        // The daily harvest is asked once its time passed, and the Board warns of chats behind (HV01 HV04 HV28).
        await dailyHarvest(life);
        await behind(life, harvestState);
        await usageLines({ sql, clock, machine: deps.machine, home: deps.home, apps: deps.apps });
        // Tool logins: one renewer, their links and their lines, on the main machine (LG31 LG34 LG36 LG42).
        await toolLogins({ sql, clock, machine: deps.machine, home: deps.home, apps: deps.apps });
        // The work of the plugins switched on (PG03 PG08).
        await extras.tick(lifeOnce);
        // A code pasted for a plan login that ended goes from the store (LG06 LG07 SE04).
        await endedCodes(sql, deps.home, clock.now());
        await retiredGone(cut);
      }
    } finally { living = false; }
  };
  const presses = { sql, clock, apps: deps.apps, settingsFile: deps.home.settings, programs: deps.turn.programs, main: { sql, home: deps.home, clock, machine: deps.machine, log: deps.log } };
  // Each chat app's reader while its token is set (MS29 AP01): Discord's presses over its gateway, held open while the
  // chats run, and Telegram's one read, which waits on the platform for every chat's next message.
  const readers: Partial<Record<Platform, () => Promise<void>>> = {};
  let discordToken = tokenOf(deps.home, "discord");
  const startReader = (platform: Platform, first: boolean) => {
    const app = deps.apps[platform];
    if (!parts.read || !app) return;
    if (app instanceof Discord) {
      const gateway = app.listen(clock, (p) => track(handlePress(presses, "discord", p)));
      readers.discord = async () => gateway.stop();
      return;
    }
    if (!(app instanceof Telegram)) return;
    const own = new AbortController();
    const signal = AbortSignal.any([abort.signal, own.signal]);
    // A read that fails is tried at the next tick.
    const loop = (async () => {
      if (first) await outage(deps);
      while (!stopped && !own.signal.aborted) {
        const rows = await sql`select cursor from bots where platform = 'telegram'` as { cursor: string | null }[];
        let read;
        try { read = await app.read(null, rows[0]?.cursor ?? null, { waitSeconds: TELEGRAM_WAIT_S, signal: AbortSignal.any([signal, readSignal("telegram")]) }); } catch (e) {
          if (stopped || own.signal.aborted) break;
          deps.log.write("warning", "logReadFailed", { platform: "telegram", reason: String((e as Error).message ?? e) });
          await nextTick(clock, signal);
          continue;
        }
        if (stopped || own.signal.aborted) break;
        // Each press is decided, and the messages stored, before the read's position moves on: when either fails the
        // position stays, and the next read brings them again (AP17); a press decided already changes nothing again.
        try {
          for (const p of read.presses ?? []) await track(handlePress(presses, "telegram", p));
          // A topic made by hand becomes a chat before the first message in it is stored, which may come in the same read.
          for (const t of read.topics ?? []) await track(topicByHand(life, t));
          await track(intake(deps, "telegram", read, null));
        } catch { await nextTick(clock, signal); }
      }
    })();
    readers.telegram = async () => { own.abort(); await loop.catch(() => {}); };
  };
  for (const platform of Object.keys(deps.apps) as Platform[]) startReader(platform, true);

  /**
   * The chat apps follow the store (SE14 SE15): a token set on the Board while the chats run starts its app and its
   * reader, and one removed stops them, so nothing reads or posts on a token that is gone.
   */
  const followTokens = async () => {
    for (const b of await sql`select platform from bots order by platform` as { platform: Platform }[]) {
      const token = tokenOf(deps.home, b.platform);
      const set = token !== null;
      if (set && !deps.apps[b.platform]) {
        const app = appFor(deps.home, b.platform, () => tokenOf(deps.home, b.platform) ?? "");
        if (app instanceof Discord) app.useScheduler(clock);
        deps.apps[b.platform] = app;
        startReader(b.platform, false);
      } else if (!set && deps.apps[b.platform]) {
        const stop = readers[b.platform];
        delete readers[b.platform];
        const app = deps.apps[b.platform];
        if (app instanceof Discord) app.close();
        delete deps.apps[b.platform];
        await stop?.();
      } else if (set && b.platform === "discord" && token !== discordToken) {
        // Authentication failure stops retries on that token. A replacement must start its gateway too (SE14 AP01).
        await readers.discord?.();
        startReader("discord", false);
      }
      if (b.platform === "discord") discordToken = token;
    }
  };

  // A worker is cut off by any stop of its runtime, which then waits for it to end as failed (WK20); a chat's turn only
  // by a teardown's, and is carried on after a restart (CT).
  const workersEnd = AbortSignal.any([ending.signal, abort.signal]);
  // Its own round: a tick that reads the platforms and starts engines can take longer than a machine counts as in touch.
  let beating = false;
  const beatNow = async () => {
    // Not before what its previous process left is known: until then it takes no work (CT17).
    if (beating || stopped || !parts.turns || !recovery) return;
    beating = true;
    try { if (await recovery.then(() => true, () => false)) await beat(sql, deps.machine, clock.now()); } finally { beating = false; }
  };
  const stopTick = clock.every(TICK_MS, () => { track(beatNow()); track(tick()); track(lifeTick()); });
  const voices: VoiceDeps = {
    sql, clock, home: deps.home, machine: deps.machine, programs: deps.turn.programs, apps: deps.apps, signal: abort.signal,
    recognizer: deps.recognizer ?? ((s) => recognizerFor(deps.home, deps.turn.programs, s, deps.turn.work)),
  };
  return {
    idle: (but = []) => settled(but),
    reconnect(platform) {
      if (stopped) return;
      reads[platform].abort();
      reads[platform] = new AbortController();
      if (platform === "discord" && readers.discord) { void readers.discord(); startReader("discord", false); }
    },
    keepCards: (chat) => keepCards(post, chat),
    async stop(opts = {}) {
      stopped = true;
      stopTick();
      abort.abort();
      if (deps.apps.discord instanceof Discord) deps.apps.discord.close();
      if (opts.endTurns !== false) ending.abort();
      await Promise.all(Object.values(readers).map((stop) => stop()));
      // No session outlives its runtime, and none holds up its stop: each one's process group is ended, one in its
      // handshake or running a turn whose command never returns included, before any turn is waited for; a turn on it
      // ends as the Hub's stop ends a turn. Its folder is kept, so it resumes there (EN33 CH17).
      await sessions.endAll();
      await settled([]);
      // An engine a Hub before this one left running, and this one took over, is cut off with it too (WK20), once no
      // tick of this one is left to take one over.
      await stopAdopted(sql, deps.machine, () => clock.now());
      if (parts.turns) slotsFrom(deps.machine, null);
      endLogins(deps.home);
    },
  };
}

/** Waits for the clock's next second, or until the chats stop. */
function nextTick(clock: Clock, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => { stop(); signal.removeEventListener("abort", finish); resolve(); };
    const stop = clock.every(1000, finish);
    signal.addEventListener("abort", finish);
  });
}

/**
 * After the main machine was down longer than Telegram keeps a bot's unread messages, General tells each person on
 * Telegram which hours may be missing there, so they can send those messages again (MS27).
 */
async function outage(deps: ChatsDeps): Promise<void> {
  const rows = await deps.sql`select read_at from bots where platform = 'telegram'` as { read_at: Date | null }[];
  const last = rows[0]?.read_at ? new Date(rows[0].read_at) : null;
  const now = deps.clock.now();
  if (!last || now.getTime() - last.getTime() <= TELEGRAM_KEEPS_MS) return;
  const zone = readSettings(deps.home.settings).settings.timeZone;
  const lost = new Date(now.getTime() - TELEGRAM_KEEPS_MS);
  const people = await deps.sql`select distinct person from accounts where platform = 'telegram' order by person` as { person: number }[];
  await deps.sql.begin(async (tx) => {
    for (const p of people) await toGeneral(tx, deps.apps, p.person, "lineOutage", { start: shownTime(last, zone), end: shownTime(now, zone), lost: shownTime(lost, zone) }, now);
    // Said once: the outage is over once it is told.
    await tx`update bots set read_at = ${now} where platform = 'telegram'`;
  });
}

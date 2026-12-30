import { spawnEngine } from "./processes.ts";
import type { Subprocess } from "bun";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { linkFree } from "../home.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { bootId } from "../machine.ts";
import { ranAs } from "../chat/jobs.ts";
import { modelFor, presetId, type Engine, type Preset } from "./presets.ts";
import { recorder, reportCleaner } from "./record.ts";
import { engineVersionOn } from "./efforts.ts";
import {
  assembly, concluded, coreServerEnv, engineHome, HOUSEHOLD_LOGIN, newResult, reasonFrom, credentialStart, startOf, turnDone,
  type Driver, type Launch, type Refusal, type Started, type TurnDeps, type TurnEvent, type TurnInput, type TurnResult,
} from "./driver.ts";

// A kept-running chat's engine (EN33 SL01 SL05): one process started once for the chat, which takes each message as a
// turn on its documented long-lived input and writes the same events a per-message turn reads, so each turn is a turn
// like any other: the gate before it, its record, its card, its settlement and its cost. Each also serves
// per-message chats, whose process ends after that one turn.

/** A JSON-RPC answer to a request the Hub made of the engine. */
export interface Reply { result?: any; error?: { code?: number; message?: string; data?: unknown } }

/** What a speaker writes to the engine: a line of its own, or a request whose answer it waits for. */
export interface Io { send(m: Record<string, unknown>): void; request(method: string, params: unknown): Promise<Reply>; capture(args: string[]): Promise<string> }

/** How one engine process is spoken to: its handshake, each message, and what each line it writes says for a turn. */
export interface Speaker {
  /** The engine's handshake once it runs, opening the conversation: its ID, one it no longer has, or why it could not. */
  open(io: Io, o: Opening): Promise<{ session: string | null } | { missing: true } | { failed: string }>;
  /**
   * Hands one message to the engine as a turn. A fresh conversation is made here, at its first turn and never before,
   * so a delete always finds it in the chat's turns (CH23).
   */
  send(io: Io, prompt: string): void;
  /** Hands the running turn one more message; a `took` event says when the engine read it. None on an engine that takes none (MS34). */
  add?(io: Io, message: number, prompt: string): boolean;
  /** Whether the engine keeps a message it was handed and did not read, and would answer it by itself in a turn of its own. */
  holds?(): boolean;
  /** What one line says for the turn running; `answered` names the Hub's request a response answers. */
  read(m: Record<string, unknown>, answered: string | null): TurnEvent[] | Promise<TurnEvent[]>;
  /** Whether this turn has model activity, excluding protocol setup notifications. */
  active?(): boolean;
  /** Filter already-redacted answer events without changing the raw stream used for reporting. */
  filter?(events: TurnEvent[]): TurnEvent[];
  /** Events every turn begins with: what the engine says once per process, as each turn's record needs it. */
  opening(): TurnEvent[];
  /** The answer to a request the engine makes of the Hub: a headless turn has nobody to ask, so it is refused. */
  answer?(m: Record<string, unknown>): Record<string, unknown> | null;
}

/** What a session opens with: the conversation to go on with, its folder and its setup. */
export interface Opening {
  sessionPath?: string; session: string | null; cwd: string; preset: Preset; model: string;
  /** Whether it pays with a key, which names its provider (EN02). */
  keyed: boolean;
  /** The MCP servers it was started with. */
  servers: string[];
}

/** An engine's kept-running mode: its long-lived process and how it is spoken to. */
export interface SessionDriver {
  /** The engine's per-message driver: its program, its key's variable and its record of conversations. */
  base: Driver;
  /** Whether its stream names each tool as it starts, before it runs (CT09). */
  startsReported: boolean;
  /** Its program's arguments and environment for the long-lived process; the prompt goes on its input, turn by turn. */
  start(l: Launch): Started;
  /** Whether the engine itself answers that a conversation is gone as it opens it; else the Hub reads its home first (CT18). */
  opensLookup: boolean;
  /** Why its engine home cannot be started in as it is, a settings file there that the Hub did not write, or null. */
  homeRefused?(engineHome: string): Line | null;
  /** A documented resume path when conversation storage and authentication live in different homes. */
  resumePath?(root: string, home: string, session: string): string | null;
  speaker(): Speaker;
  refusal?(said: string): Refusal | null;
}

/**
 * What a session runs on: a change of any part starts it again on the new setup, between turns (EN15). The key it pays
 * with counts by what it is, so a key changed under the same name ends a process that holds the old one (EN02 LG19), and
 * the person's own MCP servers count, as the engine reads its list only as it starts (EN11 EN13).
 */
const keyOf = (input: TurnInput, model: string, secret: string | null, servers: unknown): string =>
  JSON.stringify([presetId(input.preset), model, input.preset.key ?? null, secret === null ? null : createHash("sha256").update(secret).digest("hex"), input.login ?? HOUSEHOLD_LOGIN, input.person, input.vault, servers ?? null]);

/** The folder a chat's session works in when its conversation was made in none of its own: one per chat. */
export const sessionFolder = (work: string, chat: number): string => join(work, `${chat}-session`);

/**
 * The folder a session works in: the one its conversation was made in, by its name in the work folder, so an engine
 * that resumes a conversation only where it was made resumes it (SL07); a new conversation's is the chat's own.
 */
export function folderOf(work: string, chat: number, input: Pick<TurnInput, "session" | "folder">): string {
  const name = input.session ? input.folder : undefined;
  return name && name === basename(name) && name !== "." && name !== ".." ? join(work, name) : sessionFolder(work, chat);
}

type Turn = { take(m: Record<string, unknown>, answered: string | null): Promise<void>; record?: number };

/** One running engine process of one chat, whose whole life is a job of its chat (CH17). */
export class Running {
  readonly pending = new Map<number, { method: string; resolve: (r: Reply) => void }>();
  turn: Turn | null = null;
  keyRevision?: string;
  /** The conversation the engine runs, once known. */
  conversation: string | null = null;
  /** Whether a turn ran on it: a fresh conversation, once used, is no longer fresh. */
  used = false;
  /** Set when the Hub ended it: a stop, a change, a pause; anything else that ends it ended on its own (SL05). */
  ended: "stop" | "hub" | null = null;
  /** True until its handshake is over: a shutdown ends such a process before it waits for anything. */
  opening = true;
  /** Resolves once its end is recorded: its job ended and its session forgotten. */
  left: Promise<void> = Promise.resolve();
  private next = 1;
  /** Read-only engine exports belong to the same turn and Stop as its prompt (LG40 PC30). */
  private readonly stopping = new AbortController();
  private inspecting = new Set<Promise<void>>();
  private pumped: Promise<void> = Promise.resolve();
  /**
   * Resolves once the engine and every command it started are gone, and stays resolved: watched on the process itself,
   * never on its output, which a command it started may hold open (PC30).
   */
  readonly exited: Promise<void>;
  private said = "";
  /** The efforts its engine named as it said it runs on another effort than it was started with: its refusal (EN25). */
  ignored: string[] | null = null;
  /** The engine version it was started on, whose list and refusals its turns' records belong to (EN25). */
  version = "";
  constructor(readonly chat: number, readonly key: string, readonly child: Subprocess<"pipe", "pipe", "pipe">, readonly speaker: Speaker, readonly job: number, readonly folder: string, private readonly process: { reaped: Promise<void>; stop(): void }, private readonly launch: { program: string; env: Record<string, string>; deps: TurnDeps; ignores?: (said: string) => string[] | null; refused?: () => void }) {
    this.pumped = this.pump();
    this.exited = (async () => {
      await child.exited;
      // The engine is gone: what it started goes with it, so nothing of it outlives the session.
      this.stopping.abort();
      await Promise.all(this.inspecting);
      await this.process.reaped;
      await this.pumped;
    })();
    void this.errors();
  }
  /** Its error stream as it comes: a refused effort ends the session at once, before it works on another (EN25). */
  private async errors(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of this.child.stderr) {
        this.said += decoder.decode(chunk, { stream: true });
        if (this.ignored === null && (this.ignored = this.launch.ignores?.(this.said) ?? null) !== null) { this.launch.refused?.(); void this.end("hub"); }
      }
    } catch { /* its end says the rest */ }
  }
  /** The last lines it wrote on its error stream. */
  get words(): string { return this.said.trim().split("\n").slice(-3).join("\n").trim(); }
  readonly io: Io = {
    capture: async (args) => {
      if (this.ended || this.child.exitCode !== null) return "";
      let finished!: () => void;
      const ended = new Promise<void>((resolve) => { finished = resolve; });
      this.inspecting.add(ended);
      try {
        const launched = await spawnEngine(this.launch.deps, { job: this.job, record: this.turn?.record },
          [this.launch.program, ...args], { cwd: this.folder, env: this.launch.env, stdin: "ignore", stdout: "pipe", stderr: "ignore" },
          { signal: this.stopping.signal, deadline: { clock: this.launch.deps.clock, ms: 30_000 } });
        const { child: p } = launched;
        try {
          await launched.registered;
          const output = new Response(p.stdout).text();
          const code = await launched.exited;
          return code === 0 ? await output : "";
        } finally {
          launched.stop();
          await launched.forgotten;
        }
      } finally { this.inspecting.delete(ended); finished(); }
    },
    send: (m) => { try { this.child.stdin.write(JSON.stringify(m) + "\n"); this.child.stdin.flush(); } catch { /* it ended: its exit says so */ } },
    request: (method, params) => new Promise<Reply>((resolve) => {
      const id = this.next++;
      this.pending.set(id, { method, resolve });
      this.io.send({ jsonrpc: "2.0", id, method, params });
    }),
  };
  private async pump(): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    const reader = this.child.stdout.getReader();
    for (;;) {
      let chunk;
      try { chunk = await reader.read(); } catch { break; }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const text = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        if (!text.startsWith("{")) continue;
        let m: unknown;
        try { m = JSON.parse(text); } catch { continue; }
        if (!m || typeof m !== "object" || Array.isArray(m)) continue;
        await this.dispatch(m as Record<string, unknown>);
      }
    }
    // A request the process never answered is answered by its end.
    for (const [, p] of this.pending) p.resolve({ error: { message: this.words || line("turnClosed") } });
    this.pending.clear();
  }
  private async dispatch(m: Record<string, unknown>): Promise<void> {
    const id = typeof m.id === "number" ? m.id : null;
    if (id !== null && !("method" in m) && this.pending.has(id)) {
      const p = this.pending.get(id)!;
      this.pending.delete(id);
      p.resolve(m as Reply);
      await this.turn?.take(m, p.method);
      return;
    }
    if (m.id !== undefined && typeof m.method === "string") {
      const a = this.speaker.answer?.(m);
      if (a) this.io.send(a);
    }
    // A line outside any turn, such as what the engine says once as it starts, still teaches the speaker its session.
    if (this.turn) await this.turn.take(m, null);
    else await this.speaker.read(m, null);
  }
  /** Ends its whole process group, as the Hub asks, and resolves once it is gone: the engine and every command it started (PC30). */
  async end(why: "stop" | "hub"): Promise<void> {
    this.ended ??= why;
    this.stopping.abort();
    this.process.stop();
    await this.exited;
  }
}

/**
 * Why a session could not run a turn: a refusal before its start, a conversation the engine lost, a backoff not yet
 * over, a stop or a deadline during its handshake, or its own words.
 */
type NotOpen = { refused: Line | string; launchFailed?: true; raw?: boolean; missing?: boolean; later?: boolean; stopped?: boolean; late?: boolean };

const STOPPED = Symbol("stopped");

/** Resolves once the signal is aborted, at once when it is already; never without one. */
function aborted(signal: AbortSignal | undefined): Promise<typeof STOPPED> {
  return new Promise((resolve) => {
    if (!signal) return;
    if (signal.aborted) return resolve(STOPPED);
    signal.addEventListener("abort", () => resolve(STOPPED), { once: true });
  });
}

/** How long a session that keeps ending waits before it starts again, by its ends in a row (SL05 EN33). */
export function backoffMs(inRow: number): number {
  if (inRow <= 1) return 0;
  return Math.min(5_000 * 2 ** (inRow - 2), 300_000);
}

/** The Board warns once a session has ended on its own this many times in a row (EN33). */
export const ENDS_BEFORE_WARNING = 3;

/**
 * How a session's life is a job of its chat (CH17 IH30): admitted at the chat's one gate, with a stop that resolves
 * only once its process group is gone, and ended when it ends. The runtime hands in H5's job seam.
 */
export interface SessionJobs {
  admit(chat: number, preset: Preset, login: string | null, stop: () => Promise<void>): Promise<number | null>;
  end(job: number): Promise<void>;
  /** The process the session runs as, as it starts, which its machine measures (SL27). */
  ran?(job: number, pid: number): Promise<void>;
}

/**
 * The sessions of one runtime, one per kept-running chat. A session ends only when the Hub ends it or on its own; one
 * that ended on its own is counted, so starting it again keeps to a backoff (SL05).
 */
export class Sessions {
  private live = new Map<number, Running>();
  /** The folder a chat's running session works in, where its Core server tells the writes of each turn (SZ17). */
  folderOf(chat: number): string | undefined { return this.live.get(chat)?.folder; }
  private starting = new Map<number, Promise<Running | NotOpen>>();
  /** Aborted as the runtime stops: no process starts any more, and a turn on a session ends as the Hub's stop ends it. */
  private readonly stopping = new AbortController();
  readonly closing = this.stopping.signal;
  /** Ends in a row of each chat's session, and when it may start again, on the Hub's clock. */
  readonly ends = new Map<number, { inRow: number; after: number }>();
  constructor(readonly deps: TurnDeps, readonly jobs: SessionJobs, readonly once?: { folder: string; onFolder?: (folder: string) => void }) {}

  get(chat: number): Running | undefined { return this.live.get(chat); }
  chats(): number[] { return [...this.live.keys()]; }
  busy(chat: number): boolean { return !!this.live.get(chat)?.turn || this.starting.has(chat); }

  /** Whether a chat's session may start now: never before its backoff has run out. */
  due(chat: number): boolean {
    const e = this.ends.get(chat);
    return !e || this.deps.clock.now().getTime() >= e.after;
  }

  /** Whether a chat's next message must wait for its session's backoff: none runs, and none may start yet (SL05). */
  cooling(chat: number): boolean { return !this.live.has(chat) && !this.due(chat); }

  /** A turn answered on it: the ends in a row start over. */
  answered(chat: number): void { this.ends.delete(chat); }

  /** The setup, as its preset ID, model and engine version, whose effort each chat's session was refused by its engine (EN25). */
  private refusedEffort = new Map<number, string>();
  /** A setup on the engine version this machine runs now, as the refusals are kept. */
  private async refusal(preset: Preset, model: string): Promise<string> {
    return JSON.stringify([presetId(preset), model, await engineVersionOn(this.deps.sql, this.deps.machine, preset.engine)]);
  }
  /**
   * Whether the engine version this machine runs refused this setup's effort in the chat's latest session: no session on
   * it starts again before a message, whose turn then records the refusal and is held by it, so a refused effort never
   * starts a process per tick. Once a check reads another version, it starts again with no message (EN25 EN21).
   */
  async effortRefused(chat: number, preset: Preset, model: string): Promise<boolean> {
    const refusal = await this.refusal(preset, model);
    return this.refusedEffort.get(chat) === refusal;
  }

  /**
   * The chat's session on this setup and conversation: the one running when it matches, else a new one, started after
   * the old one is ended and never before its backoff. A fresh conversation (`input.session` null) takes only a session
   * no turn has used yet. The one path every session starts by, a message's or the runtime's (`kept`, with no message)
   * (SL04 SL05).
   */
  ready(input: TurnInput, driver: SessionDriver, kept = false): Promise<Running | NotOpen> {
    const chat = Number(input.chat);
    // One start at a time per chat, in the order asked: a turn that comes while the session starts waits for that start.
    const prior = this.starting.get(chat);
    const p = (async (): Promise<Running | NotOpen> => {
      // A turn's own Stop ends its wait for a start it did not ask for, the runtime's with no message (PC30 SL04).
      if (prior && (await Promise.race([prior.catch(() => null), aborted(input.signal)])) === STOPPED) return { refused: line("turnStopped"), stopped: true };
      if (input.signal?.aborted) return { refused: line("turnStopped"), stopped: true };
      const model = modelFor(input.preset, input.model);
      if (model === null) return { refused: line("whyModel") };
      const can = await credentialStart(this.deps, input.preset, driver.base);
      const key = keyOf(input, model, "refused" in can ? null : can.key, readSettings(this.deps.home.settings).agents.people[String(input.person)]?.mcp);
      // The runtime's start, asked before the session it waited for was refused its effort, starts none in its place:
      // only a message's turn has the engine judge it again. Compared with no wait between it and the look at the
      // session below, so a refusal read meanwhile is never missed (EN25 SL04).
      const refusal = kept ? await this.refusal(input.preset, model) : null;
      if (refusal !== null && this.refusedEffort.get(chat) === refusal) return { refused: line("turnEffort", { effort: input.preset.effort, model }) };
      const now = this.live.get(chat);
      if (now && !now.ended && now.child.exitCode === null && now.key === key && now.keyRevision === ("keyRevision" in can ? can.keyRevision : undefined) && (input.session ? now.conversation === input.session : !now.used)) return now;
      if (now) await this.end(chat, "hub");
      if (!this.due(chat)) return { refused: line("sessionWaits"), later: true };
      return await this.open(input, driver, model, key);
    })();
    // The chat is starting until the start it waited for is over too, so a turn that stopped waiting lets no second
    // process start beside that one.
    const both = prior ? Promise.allSettled([prior, p]).then(() => p) : p;
    this.starting.set(chat, both);
    void both.finally(() => { if (this.starting.get(chat) === both) this.starting.delete(chat); }).catch(() => {});
    return p;
  }

  private async open(input: TurnInput, driver: SessionDriver, model: string, key: string): Promise<Running | NotOpen> {
    const { deps } = this;
    const chat = Number(input.chat);
    if (this.closing.aborted) return { refused: line("turnStopped"), stopped: true };
    const ready = await credentialStart(deps, input.preset, driver.base);
    if ("refused" in ready) return { refused: ready.refused };
    const { program, key: secret } = ready;
    const version = await engineVersionOn(deps.sql, deps.machine, input.preset.engine);
    const refusal = JSON.stringify([presetId(input.preset), model, version]);
    const folder = this.once?.folder ?? folderOf(deps.work, chat, input);
    // The session's own server serves every turn of it: no message and no asker of one turn reach its launch (X43).
    const { asker: _a, message: _m, ...keptLaunch } = input;
    const launch = this.once ? input : keptLaunch;
    const checking = coreServerEnv(deps, launch);
    const coreAt = checking && await checking;
    // A Stop pressed meanwhile ends the lookups too, which then say they ran out of time: it is the Stop that ended them (PC30).
    if (input.signal?.aborted) return { refused: line("turnStopped"), stopped: true };
    if (coreAt && "refused" in coreAt) return { refused: coreAt.refused };
    if (linkFree(deps.work, folder) === "refused") return { refused: line("sessionFolderRefused") };
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    this.once?.onFolder?.(folder);
    const tmp = join(folder, "tmp");
    mkdirSync(tmp, { recursive: true });
    const started = startOf(deps, launch, driver, model, secret === null ? null : driver.base.keyVariable, folder, !this.once, coreAt);
    if ("refused" in started) return { refused: started.refused };

    const home = engineHome(deps.home, input.preset.engine, input.login ?? HOUSEHOLD_LOGIN);
    // Its home is read by the engine and written by it: none behind a link, and none holding settings of a person's (EN33).
    if (linkFree(deps.home.root, home) === "refused") return { refused: line("sessionHomeRefused") };
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const unmanaged = driver.homeRefused?.(home);
    if (unmanaged) return { refused: unmanaged };
    const env: Record<string, string> = {
      PATH: deps.programs.path, HOME: deps.programs.home, TMPDIR: tmp, LANG: "C.UTF-8",
      ...started.env,
      ...(secret === null ? {} : { [driver.base.keyVariable]: secret }),
    };
    const sessionPath = input.session && input.sessionLogin && input.sessionLogin !== (input.login ?? HOUSEHOLD_LOGIN)
      ? driver.resumePath?.(deps.home.root, engineHome(deps.home, input.preset.engine, input.sessionLogin), input.session) : null;
    // A conversation the engine no longer has is never handed anything (CT18): read in its home before it starts, or
    // answered by the engine as it opens it.
    if (input.session && !sessionPath && !driver.opensLookup) {
      const has = await driver.base.has({ program, env, engineHome: home, cwd: folder, run: async () => 1 }, input.session);
      if (!has) return { refused: line("cutWhyUnknown"), missing: true };
    }
    // Its whole life is a job of its chat, admitted at the one gate before its process starts: a chat closing, a
    // machine being retired or a turn of it that may still run admits none, and their stop ends it (CH17 IH30 CT17).
    let run: Running | null = null;
    let halted = false;
    const stopping = new AbortController();
    let owned!: () => void;
    const ownership = new Promise<void>((resolve) => { owned = resolve; });
    // Its stop resolves only once the process it started is gone and its end recorded, a start cleaning up included.
    const job = await this.jobs.admit(chat, input.preset, input.login ?? null, async () => { halted = true; stopping.abort(); await ownership; if (run) { await run.end("hub"); await run.left; } });
    if (job === null) { owned(); return { refused: line("sessionNotAdmitted") }; }
    if (halted || this.closing.aborted) { owned(); await this.jobs.end(job); return { refused: line("turnStopped"), stopped: true }; }
    let child: Subprocess<"pipe", "pipe", "pipe">;
    let forgotten: Promise<void>;
    let launched;
    try {
      // A turn that starts the engine names its folder on its record first, as `drive()` does: the engine's servers and
      // tool proxies find their turn by that folder from their first look, the tools they list as they start included
      // (X43 LG32). A session kept running owns its folder, which recovery must never remove as the turn's: its name only.
      const record = recorder(deps.sql, input.record, deps.boot ?? bootId);
      if (this.once) await record?.folder(basename(folder));
      else await record?.named(basename(folder));
      // A group of its own, so the Hub ends the engine and every command it started with it (PC30).
      launched = await spawnEngine(deps, { ...input, job }, [program, ...started.args],
        { cwd: folder, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" },
        { signal: AbortSignal.any([stopping.signal, this.closing, ...(input.signal ? [input.signal] : [])]),
          deadline: { clock: deps.clock, ms: input.startWithinMs ?? 120_000 } });
      ({ child, forgotten } = launched);
    } catch (e) {
      owned();
      // A program that cannot be started counts as an end in a row, as one that ends as it starts does (SL05 EN33).
      await this.jobs.end(job);
      this.count(chat);
      return { refused: line("turnUnexpected"), launchFailed: true };
    }
    // Owned from the moment it starts: a stop finds it, and a process whose pid cannot be recorded, which the machine
    // could neither measure nor count, is ended and reaped before its start fails (SL10 SL27).
    // A new session is the engine's to judge again: its warning marks the refusal again, of the version it ran on.
    this.refusedEffort.delete(chat);
    const r = new Running(chat, key, child, driver.speaker(), job, folder, launched, { program, env, deps, ignores: (said) => driver.base.effortIgnored?.(said, input.preset.effort) ?? null, refused: () => this.refusedEffort.set(chat, refusal) });
    r.keyRevision = "keyRevision" in ready ? ready.keyRevision : undefined;
    r.version = version;
    run = r;
    this.live.set(chat, r);
    // Physical exit must not wait on a database connection held by a turn writer. Job release still does.
    r.left = r.exited.then(() => {
      // Stop can reap the process while registration still waits; classify it before counting physical exits.
      if (launched.stopped) r.ended ??= "stop";
      return this.gone(r, forgotten);
    });
    owned();
    if (halted || this.closing.aborted) { await r.end("hub"); await r.left; return { refused: line("turnStopped"), stopped: true }; }
    try {
      await launched.registered;
      await this.jobs.ran?.(job, child.pid);
      if (this.once) await recorder(deps.sql, input.record, deps.boot ?? bootId)?.lookup(child.pid);
    } catch (error) {
      // A failed exec may already have exited and been counted by gone().
      const wasLive = this.live.get(chat) === r;
      await r.end("hub");
      await r.left;
      if (launched.stopped) return { refused: line("turnStopped"), stopped: true };
      if (launched.timedOut) return { refused: line("turnTimeout"), late: true };
      if (wasLive) this.count(chat);
      return { refused: line("turnUnexpected"), launchFailed: (error as { code?: string })?.code === "ENGINE_EXEC_FAILED" ? true : undefined };
    }
    // The launch deadline covers registration and the handshake, with cancellation armed before either waits.
    const closed = r.exited.then(() => "closed" as const);
    const opened = await Promise.race([r.speaker.open(r.io, { ...(sessionPath ? { sessionPath } : {}), session: input.session ?? null, cwd: folder, preset: input.preset, model, keyed: secret !== null, servers: started.servers }), closed]);
    launched.disarm();
    r.opening = false;
    if (launched.stopped) { await r.end("stop"); return { refused: line("turnStopped"), stopped: true }; }
    if (launched.timedOut) { await r.end("hub"); return { refused: line("turnTimeout"), late: true }; }
    if (typeof opened === "object" && "session" in opened) { r.conversation = opened.session; return r; }
    // A process that ended in its handshake is counted as it ends; any other that could not open counts here, so it is
    // not started again every second.
    if (opened === "closed") return { refused: r.words || line("turnClosed"), raw: !!r.words };
    await r.end("hub");
    this.count(chat);
    return "missing" in opened ? { refused: line("cutWhyUnknown"), missing: true } : { refused: opened.failed || r.words || line("turnClosed"), raw: !!(opened.failed || r.words) };
  }

  /** A process that ended: its job ends with it, it is forgotten, and counted when it ended on its own (SL05). */
  private async gone(run: Running, forgotten: Promise<void>): Promise<void> {
    if (this.live.get(run.chat) === run) this.live.delete(run.chat);
    if (!run.ended) this.count(run.chat);
    await forgotten;
    await this.jobs.end(run.job).catch(() => {});
  }

  /** One more end in a row of a chat's session: it starts again no sooner than its backoff (SL05 EN33). */
  private count(chat: number): void {
    const inRow = (this.ends.get(chat)?.inRow ?? 0) + 1;
    this.ends.set(chat, { inRow, after: this.deps.clock.now().getTime() + backoffMs(inRow) });
  }

  /** Ends a chat's session; `stop` is a person's Stop, after which it starts again at once (SL05). */
  async end(chat: number, why: "stop" | "hub" = "hub"): Promise<void> {
    const run = this.live.get(chat);
    if (run) { await run.end(why); await run.left; }
  }

  /**
   * Ends every session of this runtime as it stops: nothing starts any more, those in their handshake are ended first,
   * then each start is waited for, then the rest, a session running a turn included.
   */
  async endAll(): Promise<void> {
    this.stopping.abort();
    await Promise.all([...this.live.values()].filter((r) => r.opening).map(async (r) => { await r.end("hub"); await r.left; }));
    await Promise.all([...this.starting.values()].map((p) => p.catch(() => null)));
    await Promise.all([...this.live.values()].map(async (r) => { await r.end("hub"); await r.left; }));
  }

  /** A chat's session ended for good, a paused, archived or switched-off chat's: its folders go with it. */
  async close(chat: number): Promise<void> {
    const folder = this.live.get(chat)?.folder;
    await this.end(chat, "hub");
    this.ends.delete(chat);
    for (const f of new Set([sessionFolder(this.deps.work, chat), folder])) {
      if (!f || dirname(f) !== this.deps.work) continue;
      // A turn whose writes have not ended owns the folder and its receipts: it stays for that turn's recovery, which
      // ends them as work of the chat (SZ17 X32 CH17).
      if ((await this.deps.sql`select 1 from turn_records where chat = ${chat} and unsettled = ${basename(f)} limit 1`).length) continue;
      if (linkFree(dirname(this.deps.work), f) !== "refused") rmSync(f, { recursive: true, force: true });
    }
  }
}

/**
 * One turn of a kept-running chat on its session: the same steps and the same result as runTurn's, its record written
 * the same way with the session's process group and boot (CT17), its end the engine's own end of the turn. A Stop ends
 * the session's process group, which starts again at once on the same conversation (SL05); a session that ends in the
 * middle of a turn ends the turn as a cut, and starts again too.
 */
export async function runSessionTurn(deps: TurnDeps, sessions: Sessions, input: TurnInput, driver: SessionDriver, onEvent?: (e: TurnEvent) => void, onReported?: (event: Record<string, unknown>) => void): Promise<TurnResult> {
  const { preset } = input;
  const model = modelFor(preset, input.model);
  const result = newResult(preset, model, input.model);
  let failure: { error: unknown } | null = null;
  try {
    await sessionTurn(deps, sessions, input, driver, result, onEvent, onReported);
  } catch (error) {
    failure = { error };
    result.reason = line("turnUnexpected");
  }
  await turnDone(deps, input, result);
  if (failure) throw failure.error;
  return result;
}

/** One request/response turn in its caller's already admitted job. The process ends after this one answer (EN33). */
export async function runOnce(deps: TurnDeps, input: TurnInput, driver: SessionDriver, onEvent?: (e: TurnEvent) => void, onFolder?: (dir: string) => void, onReported?: (event: Record<string, unknown>) => void): Promise<TurnResult> {
  // OpenCode resumes only at the original location. Recreate that directory after a per-message cleanup; its
  // conversation remains in the engine's own store. Workers, too, resume from their first recorded turn.
  // Claude Code resumes one from any folder, so each of its turns has a folder of its own and none meets another's writes.
  const prior = input.preset.engine === "claude-code" ? undefined : input.folder ?? (input.session ? (await deps.sql`select coalesce(ran_in, folder, chat::text || '-session') as ran_in from turn_records where session = ${input.session} order by id limit 1`)[0]?.ran_in : undefined);
  const name = input.session && typeof prior === "string" && prior === basename(prior) && prior !== "." && prior !== ".." ? prior
    : `${input.chat ?? input.readsFor ?? "x"}-${randomBytes(12).toString("hex")}`;
  const folder = join(deps.work, name);
  const sessions = new Sessions(deps, {
    // The turn's caller owns its admission and stopper, just as for runTurn's stream transport.
    admit: async () => input.job ?? 0,
    end: async () => {},
    ran: async (_job, pid) => { if (input.job !== undefined) await ranAs(deps.sql, input.job, pid); },
  }, { folder, onFolder });
  try { return await runSessionTurn(deps, sessions, input, driver, onEvent, onReported); }
  finally {
    await sessions.endAll();
    if (linkFree(deps.work, folder) !== "refused") rmSync(join(folder, "tmp"), { recursive: true, force: true });
  }
}

async function sessionTurn(deps: TurnDeps, sessions: Sessions, input: TurnInput, driver: SessionDriver, result: TurnResult, onEvent?: (e: TurnEvent) => void, onReported?: (event: Record<string, unknown>) => void): Promise<void> {
  const { preset } = input;
  if (input.signal?.aborted) { result.ended = "stopped"; result.reason = line("turnStopped"); return; }
  const run = await sessions.ready(input, driver);
  if (!(run instanceof Running)) {
    result.launchFailed = run.launchFailed;
    if (run.stopped) { result.ended = "stopped"; result.reason = line("turnStopped"); return; }
    if (run.late) { result.ended = "timeout"; result.reason = line("turnTimeout"); return; }
    if (run.missing) result.ended = "no-session";
    // Its own words, read as a turn's are: a refused login or effort is named as page 207 names it.
    result.reason = run.raw ? reasonFrom(preset, run.refused, result.model) : run.refused;
    return;
  }
  // A Stop that came while the session opened: nothing was handed over, and the session goes on for the next message.
  if (input.signal?.aborted) { result.ended = "stopped"; result.reason = line("turnStopped"); return; }
  result.keyRevision = run.keyRevision;
  result.engineVersion = run.version;
  result.turn = run.folder;
  const record = recorder(deps.sql, input.record, deps.boot ?? bootId);
  // From here the engine may have its input (CT02); its process group is the session's (CT17).
  if (record) {
    await record.folder(basename(run.folder));
    // The session owns this folder; recovery must not remove it as a fresh turn's.
    if (!sessions.once) await deps.sql`update turn_records set ran_in = null where id = ${input.record!}`;
  }
  // A prestarted session keeps a stable association with the current turn even while a lookup runs.
  await deps.sql`update engine_processes set record = ${input.record ?? null} where pid = ${run.child.pid} and owner_pid = ${process.pid}`;
  if (record) await record.handing();
  if (record) await record.started(run.child.pid);
  const seen = assembly(result);
  let refused: Refusal | null = null;
  let resolve!: () => void;
  // The turn ends on the engine's own end, or on the process's end, which is kept, so an engine that ended before this
  // turn was listening still ends it.
  const ended = new Promise<"end">((r) => { resolve = () => r("end"); });
  const over = Promise.race([ended, run.exited.then(() => "closed" as const)]);
  const take = (e: TurnEvent) => {
    // What the speaker knows of the process already is no sign that the engine took the prompt (MS04).
    if (sent) onEvent?.(e);
    if (e.kind === "refused") refused ??= e.as;
    else if (e.kind === "window") result.windows.push(e.window.at ? e.window : { ...e.window, at: deps.clock.now() });
    else seen.take(e);
  };
  let sent = false;
  let done = false;
  let ending = false;
  let heard = false;
  let stopped = false;
  let timedOut = false;
  const events = async (list: TurnEvent[]) => {
    if (!list.length) return;
    // Stored before the Hub acts on them, so a turn cut off later is judged by every step it took (CT04 CT09).
    await record?.events(list);
    for (const e of list) take(e);
    if (!done && list.some((e) => e.kind === "end")) { done = true; resolve(); }
  };
  const report = reportCleaner();
  run.turn = {
    record: input.record,
    take: async (m, answered) => {
      if (done) return;
      // Only what the engine says of its own counts as heard: a reply to making the conversation or choosing its setup
      // comes before the message is in, and a turn whose setup never answers still meets its deadline (EN33).
      const read = await run.speaker.read(m, answered);
      heard ||= run.speaker.active?.() ?? (answered === null);
      // A message left unread is its own next turn, which the Hub starts: the engine ends before it takes it by itself.
      ending ||= read.some((e) => e.kind === "end");
      if (ending && run.speaker.holds?.()) void run.end("hub");
      onReported?.(report(read, m));
      await events(run.speaker.filter?.(read) ?? read);
    },
  };
  // A Stop before the message went in only ends the turn; once it went in, it ends the session's process group (PC30).
  const stop = () => { stopped = true; if (sent) void run.end("stop"); };
  input.signal?.addEventListener("abort", stop, { once: true });
  // The deadline runs on the Hub's clock: an engine that says nothing in time has its session ended.
  const deadline = deps.clock.every(input.startWithinMs ?? 120_000, () => { deadline(); if (!heard) { timedOut = true; void run.end("hub"); } });
  try {
    await events(run.speaker.opening());
    // A Stop pressed while the record was written is seen here, before the engine has anything.
    if (input.signal?.aborted) stopped = true;
    if (!stopped) {
      run.used = true;
      sent = true;
      run.speaker.send(run.io, input.prompt);
      if (run.speaker.add) input.adds?.((message, prompt) => !ending && !stopped && !run.ended && run.speaker.add!(run.io, message, prompt));
      await over;
    }
  } finally {
    deadline();
    input.signal?.removeEventListener("abort", stop);
    run.turn = null;
  }
  // A session the Hub ended in the middle of the turn, a pause, an archive or a retirement through its job's stop, ends
  // the turn as a Stop does (SL18 CH17).
  if (!seen.end && run.ended && !timedOut) stopped = true;
  // A message that never went in was never the engine's: it may go again (CT02). Else the record is whole when the
  // engine ended the turn with its own end, or the Hub cut it on an engine that names each tool before it runs (CT09).
  if (!sent) await record?.notStarted();
  else await record?.done(stopped && driver.startsReported);
  result.session = result.session ?? run.conversation;
  // A fresh conversation is named by the engine in its first turn: the session goes on with it from now on.
  run.conversation ??= result.session;
  concluded(result, preset, seen, { stopped, timedOut, said: seen.end ? "" : run.words, refused, refusal: driver.refusal, ignored: run.ignored });
  if (result.ended === "answered") sessions.answered(Number(input.chat));
}

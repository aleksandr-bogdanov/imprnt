import { secretText, withoutSecrets } from "../secrets/redact.ts";
import type { SQL } from "bun";
import type { TurnEvent } from "./driver.ts";

// A turn's record (page 206): the tool calls of the turn as its engine reported them, stored as they arrive, so a turn
// cut off can be judged by what it did, the same way on every engine (CT04 CT09). The driver writes it: the engine's
// process group as it starts (CT17), then each event in order, and last that every event it read, to the engine's own
// end, is stored. A write that fails leaves a gap, and a record with a gap, or one whose writer died, is never complete.

/** What a tool call does, the one table every engine's tools are judged by (CT04 CT09). */
export type ActionKind = "read" | "search" | "plan" | "change";

/** One tool call in a record: what it does and what it was given, as the engine wrote it. */
export interface Action { kind: ActionKind; target: string | null }

/**
 * Each engine's own tools that only read, search or plan, by the name its stream gives them: Claude Code's (`Read`,
 * `Glob`, `Grep`, `LS`, `WebSearch`, `WebFetch`, `TodoWrite`), Codex's (`web_search`, `update_plan`) and OpenCode's
 * (`read`, `glob`, `grep`, `list`, `webfetch`, `websearch`, `todowrite`, `todoread`). Every other tool may change
 * something, a shell command on every engine included, even one that only reads (CT09).
 */
const KINDS: Record<string, ActionKind> = {
  Read: "read", LS: "read", WebFetch: "read", Glob: "search", Grep: "search", WebSearch: "search", TodoWrite: "plan",
  web_search: "search", update_plan: "plan",
  read: "read", list: "read", webfetch: "read", glob: "search", grep: "search", websearch: "search", todowrite: "plan", todoread: "plan",
};

/** The MCP tools that only read: Core's vault search and its context tools. Every other MCP tool, the Hub's Ask included, may change something. */
const READ_ONLY_MCP: Record<string, ActionKind> = { "imprnt/search": "search", "imprnt/recall": "search", "imprnt/rules": "read", "imprnt/context": "read" };

/** The fields a tool's input names its target in, as each engine writes them. */
const TARGETS = ["command", "cmd", "file_path", "filePath", "notebook_path", "path", "pattern", "query", "url", "open"];

/** A tool call as the one table judges it: an MCP tool by its server and its own name, as Claude Code, Codex and OpenCode name them. */
export function actionOf(name: string, input?: Record<string, unknown>): Action {
  const mcp = name.match(/^mcp__(.+?)__(.+)$/) ?? name.match(/^(imprnt|hub)_(.+)$/);
  const kind = mcp && mcp[1] === "imprnt" && mcp[2] === "undo" && !input?.commit ? "read" : mcp ? READ_ONLY_MCP[`${mcp[1]}/${mcp[2]}`] ?? "change" : KINDS[name] ?? "change";
  const field = TARGETS.find((f) => typeof input?.[f] === "string" && input[f]);
  return { kind, target: field ? String(input![field]).slice(0, 300) : null };
}

/** The actions a record's events name, in order: one per tool call the engine reported. */
export const actionsOf = (events: TurnEvent[]): Action[] => events.flatMap((e) => (e.kind === "tool" ? [actionOf(e.name, e.input)] : []));

export interface Recorder {
  /** The turn's own folder, by its name in the work folder, kept so recovery removes it once the turn is shown gone. */
  folder(name: string): Promise<void>;
  /** The folder of the session the turn runs on, by its name: the session's own, never removed as the turn's (SL07). */
  named(name: string): Promise<void>;
  /**
   * Its input goes to the engine now: from here on it may have received it, under this boot of the machine (CT02 CT17).
   * A write that fails throws, and the engine is not started: a record that says it was never handed must be true.
   */
  handing(): Promise<void>;
  /** OpenCode's lookup of the conversation, the turn's own process before any input is handed over, as it starts (CT17). */
  lookup(pid: number): Promise<void>;
  /** The engine's process never started: its input was never handed over (CT02). */
  notStarted(): Promise<void>;
  /** The engine's process group, as it starts. */
  started(pid: number): Promise<void>;
  /** The events one line of the engine's stream says, or its exit says, stored in order before the Hub acts on them. */
  events(events: TurnEvent[]): Promise<void>;
  /**
   * The engine's stream has ended: the record is complete when every event read was stored and the engine ended it
   * with its own end, or the Hub cut it (`cut`) on an engine that names each tool before it runs.
   */
  done(cut: boolean): Promise<void>;
}

/** An engine's own report of its events, a streamed message in it redacted with the context of its preceding chunks, for
 * a page that shows it unasked. Message/part identity follows assembly(), including ACP's interleaved late parts. */
export function reportCleaner() {
  const parts = new Map<string, number>();
  const streams = new Map<string, { raw: string; safe: string }>();
  return (events: TurnEvent[], raw: Record<string, unknown>): Record<string, unknown> => {
    const replacements = new Map<string, string>();
    for (const e of events) {
      if (e.kind !== "text") continue;
      // Text without a message identity is a complete message, not a continuation.
      const ordinal = e.ordinal ?? (e.message === undefined ? 0 : parts.get(e.message) ?? 0);
      if (e.message !== undefined && e.ordinal === undefined) parts.set(e.message, ordinal + 1);
      const key = e.message === undefined ? null : `${e.message}:${ordinal}`;
      const previous = key === null ? undefined : streams.get(key);
      const whole = (previous?.raw ?? "") + e.text;
      const clean = secretText(whole);
      const text = clean.slice(previous?.safe.length ?? 0);
      if (key !== null) streams.set(key, { raw: whole, safe: clean });
      replacements.set(e.text, text);
    }
    const replace = (v: unknown): unknown => typeof v === "string" ? replacements.get(v) ?? v
      : Array.isArray(v) ? v.map(replace) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, replace(x)])) : v;
    return replace(raw) as Record<string, unknown>;
  };
}

/** An event as its record keeps it: what the agent wrote whole, since it is the answer the person asked for, and no secret in anything else (SE04). */
const kept = (e: TurnEvent): unknown => e.kind === "text" ? e : e.kind === "end" && e.text !== undefined ? { ...withoutSecrets(e) as object, text: e.text } : withoutSecrets(e);

/**
 * The writer of one turn's record, or null for a turn that keeps none (a handover). It stores events only:
 * what they come to, the answer among it, is the driver's own assembly of them, live or read back after a restart (CT01).
 */
export function recorder(sql: SQL, id: number | undefined, boot: () => Promise<string>): Recorder | null {
  if (id === undefined) return null;
  let stored = 0;
  let gap = false;
  let ended = false;
  const store = async (run: () => Promise<unknown>) => {
    if (gap) return;
    try { await run(); } catch { gap = true; }
  };
  return {
    // The turn's writes there are its own until they end (X32).
    folder: (name) => store(() => sql`update turn_records set folder = ${name}, ran_in = ${name}, unsettled = ${name} where id = ${id}`),
    named: (name) => store(() => sql`update turn_records set folder = ${name} where id = ${id}`),
    // The lookup's process group, ended by now, is no longer the turn's: the engine's is written as it starts.
    handing: async () => { await sql`update turn_records set handed = true, boot = ${await boot()}, pid = null where id = ${id}`; },
    lookup: async (pid) => { const b = await boot(); await store(() => sql`update turn_records set pid = ${pid}, boot = ${b} where id = ${id}`); },
    notStarted: () => store(() => sql`update turn_records set handed = false where id = ${id}`),
    started: (pid) => store(() => sql`update turn_records set pid = ${pid} where id = ${id}`),
    async events(events) {
      if (!events.length) return;
      const n = ++stored;
      ended ||= events.some((e) => e.kind === "end");
      // The session as soon as the engine names it, so carrying on after a hard restart resumes it (CT11 CT18).
      const session = events.find((e): e is Extract<TurnEvent, { kind: "session" }> => e.kind === "session")?.id ?? null;
      await store(() => sql`update turn_records set stored = ${n}, events = events || ${JSON.stringify(events.map(kept))}::text::jsonb,
                            session = coalesce(session, ${session}) where id = ${id}`);
    },
    // An engine that ended with no end of its own may have run more than it reported, however its output drained; one
    // the Hub cut ran only what it named, when it names each tool as it starts, which OpenCode does not (CT09).
    done: (cut) => (ended || cut ? store(() => sql`update turn_records set complete = true where id = ${id} and stored = ${stored}`) : Promise.resolve()),
  };
}

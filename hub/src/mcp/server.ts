import { createHash } from "node:crypto";
import type { SQL } from "bun";
import { actsOnYes, askerOf, ask, ownTool, QuestionRefused, registerKind, type Asking, type Choice, type QuestionRow, YES_OR_WITHDRAW } from "../chat/questions.ts";
import { systemClock, type Clock } from "../clock.ts";
import { machineLogin, type Home } from "../home.ts";
import { thisMachine } from "../machines/joined.ts";
import { connect } from "../store/postgres.ts";
import { line, type Line } from "../text/catalog.ts";
import { reply } from "../text/out.ts";
import { sendFileTool } from "../voice/send.ts";
import { CHAT_TOOL_NAMES, CHAT_TOOLS, chatTool } from "./chat-tools.ts";
import { WORKER_TOOL, workerTool } from "../workers/tool.ts";
import { MESSAGE_TOOL, messageTool } from "../messages/tool.ts";
import { COUNCIL_TOOL, councilTool } from "../councils/tool.ts";
import { pluginsOn } from "../plugins/registry.ts";
import { SECRET_TOOL, secretTool } from "../secrets/chat.ts";
import { turnOwner } from "../messages/messages.ts";
import { askSync, type Told } from "../sync/requests.ts";
import { turnIn } from "../chat/asker.ts";
// The shared zone's Share question, which an agent asks through Ask (SZ14 SZ09).
import "../zone/share.ts";

// The Hub's own MCP server, which every engine is handed for every chat (EN11): JSON-RPC 2.0 over stdio, one message
// per line. Its tools come with the units that own them; the Ask tool asks the person a question with buttons in the
// chat the Hub started this server for, and gives the press back (AP21). The chat comes from the Hub's own arguments,
// never from the agent, and so does the person whose message the turn answers, who alone can answer the question.

// The Ask tool's own questions: nothing runs on their press and they give no yes to any action; the press goes back to
// the agent. An action that needs a yes is asked as that action, of its flow's kind, whose code runs it (AP21).
registerKind("ask", {});

const PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"];

/** One MCP tool of the Hub: what the engine is told about it. Later units add theirs here. */
export interface HubTool { name: string; description: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown> }

export const HUB_TOOLS: HubTool[] = [
  {
    name: "ask",
    description: line("mcpAskAbout"),
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: line("mcpAskQuestion") },
        details: { type: "string", description: line("mcpAskDetails") },
        choices: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 5, description: line("mcpAskChoices") },
        action: { type: "object", properties: { kind: { type: "string" } }, required: ["kind"], description: line("mcpAskAction") },
      },
      additionalProperties: false,
    },
    // The answer for a program: the question's id, which an action that needs a yes is handed, and the press.
    outputSchema: {
      type: "object",
      properties: { question: { type: "integer" }, answer: { type: "string", enum: ["approved", "chosen", "withdrawn", "expired", "changed"] }, choice: { type: "string" } },
      required: ["question", "answer"],
    },
  },
  {
    name: "sync",
    description: line("mcpSyncAbout"),
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "send_file",
    description: line("mcpSendFileAbout"),
    inputSchema: { type: "object", properties: { path: { type: "string", description: line("mcpSendFilePath") } }, required: ["path"], additionalProperties: false },
  },
];

/** Where the server's tools act: the Hub's home, the chat the engine answers in, and the person whose message it answers. */
export interface McpContext {
  home: Home; chat: number | null; person?: number | null; clock?: Clock; message?: number | null;
  /** The engine's own folder, on every chat launch: it names the one turn each call belongs to (X43). */
  folder?: string | null;
  /** A kept-running chat's server, started once for many turns: each call reads its turn from the store (EN33 X43). */
  kept?: boolean;
  /** A worker's own server, which reads its chat and its asker from the store and has only the Ask tool (WK19 WK34). */
  worker?: number | null;
  /** A harvest may propose sharing a linked private note; the person's press alone moves it (SZ09). */
  harvest?: boolean;
}

/**
 * What a kept-running chat's server acts for on one call: the message its session's open turn answers, found by the
 * session's folder, and that message's asker, read from the store, never from the server's launch; with no such turn,
 * no message and no person (EN33 X43).
 */
export async function turnNow(ctx: McpContext): Promise<McpContext> {
  if (ctx.chat === null) return { ...ctx, kept: false };
  const sql = connect(ctx.home, machineLogin(thisMachine(ctx.home)), undefined, 1);
  try {
    const now = await turnIn(sql, ctx.chat, ctx.folder);
    return { ...ctx, kept: false, message: now.message, ...(now.asker === null ? {} : { person: now.asker }) };
  } finally { await sql.close().catch(() => {}); }
}

type Message = { jsonrpc?: string; id?: string | number | null; method?: unknown; params?: unknown };
type Answer = Record<string, unknown>;

/** The answer to one message, or null for a notification; a tool that waits for a person answers later. */
/** The Hub's tools a chat's agent has now, those of the plugins that are on too. */
export const chatTools = (home: Home | undefined): HubTool[] => [...HUB_TOOLS, ...CHAT_TOOLS, WORKER_TOOL, MESSAGE_TOOL, COUNCIL_TOOL, SECRET_TOOL, ...(home ? pluginsOn(home.settings) : []).flatMap((p) => p.tools?.() ?? []).map(({ call: _, ...t }) => t)];

/**
 * An engine may keep the tools as a conversation got them, for as long as it lasts, so one that began before a tool
 * changed is told how it works now (EN38). `known` is what the conversation has, a fingerprint by name, null when that
 * was never written down.
 */
export function toolNews(home: Home, known: Record<string, string> | null): { now: Record<string, string>; lines: string[] } {
  const tools = chatTools(home), print = (t: HubTool) => createHash("sha256").update(JSON.stringify(t)).digest("hex").slice(0, 16);
  const news = tools.filter((t) => known?.[t.name] !== print(t));
  return { now: Object.fromEntries(tools.map((t) => [t.name, print(t)])), lines: news.length ? [line("agentToolsChanged"), ...news.map((t) => JSON.stringify(t))] : [] };
}

export function answer(msg: unknown, ctx?: McpContext): Answer | null | Promise<Answer> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: line("mcpBadRequest") } };
  const m = msg as Message;
  if (!("id" in m)) return null;
  const id = m.id ?? null;
  const params = (m.params && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;
  // Every Hub tool's refusal to a chat carries what to do next, in this one place, so the chat tells the person rather
  // than searching the Hub's home, database and source for why (CH62). A worker or a harvest has no person to tell.
  const toPerson = ctx?.worker == null && !ctx?.harvest;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result: toPerson ? refusedNext(result) : result });
  switch (m.method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const protocolVersion = typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[PROTOCOL_VERSIONS.length - 1];
      return ok({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "imprnt-hub", version: "0.0.0" } });
    }
    case "ping": return ok({});
    // A worker's server offers the Ask tool alone: a worker starts no workers, councils or messages (WK19 WK34).
    case "tools/list": return ok({ tools: ctx?.worker != null || ctx?.harvest ? HUB_TOOLS.filter((t) => t.name === "ask") : chatTools(ctx?.home) });
    case "tools/call": {
      if (ctx?.harvest && params.name !== "ask") return ok({ content: [{ type: "text", text: line("mcpHarvestNotHere") }], isError: true });
      if (ctx?.worker != null && params.name !== "ask") return ok({ content: [{ type: "text", text: line("mcpWorkerNotHere") }], isError: true });
      if (ctx?.kept) return turnNow(ctx).then((now) => answer(msg, now) as Answer | Promise<Answer>, () => ({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
      if (params.name === MESSAGE_TOOL.name) {
        const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        return messageTool(ctx, args).then(ok, () => ({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
      }
      if (params.name === COUNCIL_TOOL.name) {
        const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        return councilTool(ctx, args).then(ok, () => ({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
      }
      // A value a person asks to see gets a Show button; the tool gives the agent no value (SE13 SE08).
      if (params.name === SECRET_TOOL.name) {
        const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        return secretTool(ctx, args).then(ok, () => ({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
      }
      const own = ctx && pluginsOn(ctx.home.settings).flatMap((p) => p.tools?.() ?? []).find((t) => t.name === params.name);
      if (own) {
        const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        return own.call(ctx, args).then(ok, () => ({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
      }
      if (params.name === WORKER_TOOL.name) {
        const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        return workerTool(ctx, args).then(ok, () => ({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
      }
      if (params.name === "ask") {
        const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        // A call that fails gets an error, never silence: the engine waits on every call it made (JSON-RPC 2.0's internal error).
        return askTool(ctx, args).then(ok, () => ({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
      }
      if (params.name === "sync") {
        if (!ctx) return ok({ content: [{ type: "text", text: line("mcpNoChat") }], isError: true });
        return syncTool(ctx).then(ok, () => ({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
      }
      if (params.name === "send_file") {
        const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        if (!ctx) return ok({ content: [{ type: "text", text: line("mcpNoChat") }], isError: true });
        return sendFileTool({ home: ctx.home, chat: ctx.chat, message: ctx.message ?? null, folder: ctx.folder ?? null, clock: ctx.clock ?? systemClock }, args).then(ok);
      }
      if (typeof params.name === "string" && CHAT_TOOL_NAMES.has(params.name)) {
        const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        return chatTool(ctx, params.name, args).then(ok, () => ({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
      }
      return { jsonrpc: "2.0", id, error: { code: -32602, message: line("mcpUnknownTool", { tool: String(params.name ?? "") }) } };
    }
    default: return { jsonrpc: "2.0", id, error: { code: -32601, message: line("mcpUnknownTool", { tool: String(m.method ?? "") }) } };
  }
}

/** A refusal with the line that says what to do next added after the tool's own words (CH62). */
function refusedNext(result: unknown): unknown {
  const r = result as { isError?: unknown; content?: unknown } | null;
  if (!r || r.isError !== true || !Array.isArray(r.content)) return result;
  return { ...r, content: [...r.content, { type: "text", text: line("mcpRefusedNext") }] };
}

/** What the agent is told of the press: words for it, and the question's id with the press for a program (AP21). */
export function told(q: QuestionRow): Record<string, unknown> {
  const said: Record<QuestionRow["state"], [string, Line]> = {
    approved: ["approved", line("agentAskApproved")], chosen: ["chosen", line("agentAskChose", { choice: q.answer ?? "" })],
    withdrawn: ["withdrawn", line("agentAskWithdrawn")], stale: ["changed", line("agentAskChanged")], expired: ["expired", line("agentAskExpired")], open: ["expired", line("agentAskExpired")],
    failed: ["failed", line("questionFailed", { reason: String(q.subject?.failed ?? "") })],
  };
  const [answer, words] = said[q.state];
  const structured = { question: Number(q.id), answer, ...(q.state === "chosen" ? { choice: q.answer ?? "" } : {}) };
  // A client that reads no structured content gets it as text too (MCP 2025-06-18, tools: structured content).
  return { content: [{ type: "text", text: words }, { type: "text", text: JSON.stringify(structured) }], structuredContent: structured, isError: false };
}

/** A tool call that cannot be done, as the agent reads it: the tool's own error, not the protocol's. */
const refused = (text: Line) => ({ content: [{ type: "text", text }], isError: true });

/**
 * The Ask tool: one question in the chat's channel, for the person whose message the turn answers, the chat's own
 * person for a harvest, or the last person who wrote there when none did; a button for each choice, or Approve and
 * Withdraw (AP21 AP01 AP04). An action is asked as its flow's kind, which builds what it shows, and the press is told
 * once that flow has run it or found it changed. It waits on the Hub's clock for the press, which the chats decide and store. A question that cannot be
 * shown is refused, unstored.
 */
async function askTool(ctx: McpContext | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const action = args.action && typeof args.action === "object" && !Array.isArray(args.action) ? args.action as Record<string, unknown> : null;
  if (ctx?.harvest && (action?.kind !== "zone-share" || action.to !== "shared" || typeof action.links !== "string" || !action.links.trim())) return refused(line("mcpHarvestNotHere"));
  const question = typeof args.question === "string" && args.question.trim() ? args.question : null;
  if (!ctx || (ctx.chat === null && ctx.worker == null)) return refused(line("mcpNoChat"));
  if (!action && !question) return refused(line("mcpAskNothing"));
  const clock = ctx.clock ?? systemClock;
  let sql: SQL | null = null;
  let worker: WorkerAsking | null = null;
  try {
    sql = connect(ctx.home, machineLogin(thisMachine(ctx.home)), undefined, 1);
    if (ctx.worker != null) {
      worker = await workerAsking(sql, ctx.worker);
      if (!worker) return refused(line("mcpNoChat"));
    }
    const chat = worker ? worker.chat : ctx.chat!;
    // A turn that handles another chat's message asks its own chat's person, never the sender's (AM31 AP04). A harvest is
    // the chat's person's own work in their vault, so its offer to share a note too is theirs, whoever wrote last (X43 SZ09).
    const person = worker ? worker.person : ctx.harvest ? (await sql`select person from chats where id = ${chat}` as { person: number }[]).map((c) => Number(c.person))[0] ?? null
      : ctx.person ?? await turnOwner(sql, chat, ctx.message ?? (await turnIn(sql, chat, ctx.folder)).message) ?? await askerOf(sql, chat);
    if (person === null) return refused(line("mcpNoChat"));
    let asking: Asking;
    if (action) {
      const { kind, ...proposal } = action;
      if (kind === "machine-setting" && proposal.machine === undefined) proposal.machine = (await sql`select machine from chats where id = ${chat}`)[0]?.machine;
      // A chat's making and delete have their own tools, which check the person's own message (CH02 CH16).
      if (ownTool(String(kind ?? ""))) return refused(line("mcpAskOwnTool", { kind: String(kind) }));
      asking = { chat, person, kind: String(kind ?? ""), proposal, ...(worker ? { asks: worker.name } : {}) };
    } else {
      // The choices are shown as the agent gave them or the question is refused: never cut, filtered or replaced (AP21).
      const choices = args.choices;
      if (choices !== undefined && (!Array.isArray(choices) || choices.length < 2 || choices.length > 5 || !choices.every((c) => typeof c === "string" && !!c.trim()))) return refused(line("mcpAskBadChoices"));
      const buttons: Choice[] = choices ? (choices as string[]).map((label) => ({ label, role: "choice" })) : YES_OR_WITHDRAW();
      asking = { chat, person, kind: "ask", shows: question!, details: typeof args.details === "string" ? args.details : null, buttons, ...(worker ? { asks: worker.name } : {}) };
    }
    let id: number;
    try {
      id = await ask({ sql, settingsFile: ctx.home.settings, clock }, asking, clock.now());
    } catch (e) {
      if (e instanceof QuestionRefused) return refused(e.said);
      throw e;
    }
    return told(await pressed(sql, id, clock, worker?.id));
  } finally {
    await sql?.close().catch(() => {});
  }
}

/** A worker as it asks, while it works: its name, its chat, and who answers, the person whose turn started it (WK34 AP04 X43). */
export interface WorkerAsking { id: number; name: string; chat: number; person: number | null }

/** The working worker a worker's own server serves, as it asks in its chat's channel; null once it ended. */
export async function workerAsking(sql: SQL, id: number): Promise<WorkerAsking | null> {
  const w = (await sql`select id, name, chat, asker from workers where id = ${id} and state = 'working'` as { id: number; name: string; chat: number; asker: number | null }[])[0];
  if (!w) return null;
  return { id: Number(w.id), name: w.name, chat: Number(w.chat), person: w.asker !== null ? Number(w.asker) : await askerOf(sql, Number(w.chat)) };
}

/**
 * A question once pressed, waited for on the Hub's clock: an approved action once its flow has claimed it, or found it
 * changed and ran nothing (AP19 AP21). A worker waiting on it is never silent, with any number of its questions open
 * (WK12 WK34).
 */
export async function pressed(sql: SQL, id: number, clock: Clock, worker?: number): Promise<QuestionRow> {
  if (worker !== undefined) await sql`update workers set asking = array_append(asking, ${id}::bigint) where id = ${worker}`;
  try {
    for (;;) {
      const row = (await sql`select * from questions where id = ${id}` as QuestionRow[])[0];
      if (row && row.state !== "open" && !(row.state === "approved" && actsOnYes(row.kind) && !row.done_at)) return row;
      await new Promise<void>((resolve) => { const stop = clock.every(1000, () => { stop(); resolve(); }); });
    }
  } finally {
    if (worker !== undefined) await sql`update workers set asking = array_remove(asking, ${id}::bigint), output_at = ${clock.now()} where id = ${worker}`.catch(() => {});
  }
}

/**
 * The Sync tool (SY23): a request for this machine, the chat's, which its own sync takes at its next tick, as Sync now
 * and a nudge are taken, so two runs never work on one copy at once; the answer waits for the run on the Hub's clock
 * and says what was sent and taken.
 */
async function syncTool(ctx: McpContext): Promise<Record<string, unknown>> {
  const clock = ctx.clock ?? systemClock;
  const machine = thisMachine(ctx.home);
  const sql = connect(ctx.home, machineLogin(machine), undefined, 1);
  try {
    const id = await askSync(sql, machine, null);
    for (;;) {
      const row = (await sql`select result from sync_requests where id = ${id} and done_at is not null` as { result: Told }[])[0];
      if (row) {
        const r = row.result;
        const text = r.off ? line("syncToolOff") : r.broke ? line("syncToolBroke") : r.failed.length ? line("syncToolFailed", { sent: r.sent, taken: r.taken, failed: r.failed.join(", ") }) : line("syncToolDone", { sent: r.sent, taken: r.taken });
        return { content: [{ type: "text", text }], isError: false };
      }
      await new Promise<void>((resolve) => { const stop = clock.every(1000, () => { stop(); resolve(); }); });
    }
  } finally { await sql.close().catch(() => {}); }
}

/** Serves stdin until it closes; a waiting tool call holds up no other message. */
export async function serve(ctx: McpContext): Promise<void> {
  let buffer = "";
  const decoder = new TextDecoder();
  const waiting: Promise<void>[] = [];
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n")) >= 0) {
      const text = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 1);
      if (!text) continue;
      let msg: unknown;
      try { msg = JSON.parse(text); } catch { msg = null; }
      const r = answer(msg, ctx);
      if (r instanceof Promise) waiting.push(r.then(reply));
      else if (r) reply(r);
    }
  }
  await Promise.all(waiting);
}

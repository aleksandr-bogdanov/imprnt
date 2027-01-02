import type { SQL } from "bun";
import { ask, correct, QUIET, QuestionRefused, type KindDeps, type QuestionRow } from "../chat/questions.ts";
import { chatOf, renameRefusal, request, type RequestKind } from "../chat/lifecycle.ts";
import { shownTime } from "../chat/turns.ts";
import { searchMessages } from "../board/search.ts";
import { timeOn } from "../daily.ts";
import { holdsOutside, marked } from "../plugins/talk.ts";
import { thisMachine } from "../machines/joined.ts";
import { turnIn } from "../chat/asker.ts";
import { nameKey } from "../chat/names.ts";
import type { ChatRow } from "../chat/posts.ts";
import { activeSetup, type Asked } from "../chat/setup.ts";
import "../chat/asks.ts";
import { systemClock } from "../clock.ts";
import { copyOf, effortNamed, findPreset, presetId, presetName, presetNamedBy, presetsFitting } from "../engines/presets.ts";
import { cachedEfforts } from "../engines/efforts.ts";
import { machineLogin } from "../home.ts";
import { harvestModeOf, readSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { line, type Line } from "../text/catalog.ts";
import type { HubTool, McpContext } from "./server.ts";

// The Hub's chat tools (page 204, EN15): the chat's model reads a person's words and asks the Hub, one tool per
// request. Every one of them counts only while the turn of the engine making the call answers that person's own
// message, which the Hub reads from the store by the engine's own folder, never from the agent's word (CH16 CH38 X43):
// a starting brief, background work and a fix get a refusal. A new chat, a delete and a setup change are questions with
// Approve (CH04 CH21 EN15); the rest run at once (CH10 CH20 CH41 CH53 CH63).

const chatArg = { type: "string", description: line("mcpChatArg") };

export const CHAT_TOOLS: HubTool[] = [
  { name: "chat_new", description: line("mcpNewAbout"), inputSchema: { type: "object", properties: {
    name: { type: "string", description: line("mcpNameArg") }, brief: { type: "string", description: line("mcpBriefArg") },
    machine: { type: "string", description: line("mcpMachineArg") }, setup: { type: "string", description: line("mcpSetupArg") },
    question: { type: "integer", description: line("mcpQuestionArg") },
  }, required: ["name"], additionalProperties: false } },
  { name: "chat_archive", description: line("mcpArchiveAbout"), inputSchema: { type: "object", properties: { chat: chatArg }, additionalProperties: false } },
  { name: "chat_reopen", description: line("mcpReopenAbout"), inputSchema: { type: "object", properties: { chat: chatArg }, additionalProperties: false } },
  { name: "chat_rename", description: line("mcpRenameAbout"), inputSchema: { type: "object", properties: {
    chat: chatArg, name: { type: "string", description: line("mcpRenameArg") },
  }, required: ["name"], additionalProperties: false } },
  { name: "chat_compact", description: line("mcpCompactAbout"), inputSchema: { type: "object", properties: { chat: chatArg, keep: { type: "string", description: line("mcpKeepArg") } }, additionalProperties: false } },
  { name: "chat_harvest", description: line("mcpHarvestAbout"), inputSchema: { type: "object", properties: {
    from: { type: "string", description: line("mcpHarvestFromArg") }, model: { type: "string", description: line("mcpHarvestModelArg") },
  }, additionalProperties: false } },
  { name: "chat_reconnect", description: line("mcpReconnectAbout"), inputSchema: { type: "object", properties: { chat: chatArg }, additionalProperties: false } },
  { name: "chat_delete", description: line("mcpDeleteAbout"), inputSchema: { type: "object", properties: { chat: chatArg }, additionalProperties: false } },
  { name: "chat_find", description: line("mcpFindAbout"), inputSchema: { type: "object", properties: { words: { type: "string", description: line("mcpFindWordsArg") } }, required: ["words"], additionalProperties: false } },
  { name: "chat_retry", description: line("mcpRetryAbout"), inputSchema: { type: "object", properties: { chat: chatArg }, additionalProperties: false } },
  { name: "chat_change", description: line("mcpChangeWholeAbout"), inputSchema: { type: "object", properties: {
    chat: chatArg, setup: { type: "string", description: line("mcpSetupArg") }, model: { type: "string", description: line("mcpModelArg") }, effort: { type: "string", description: line("mcpEffortArg") },
  }, additionalProperties: false } },
];

export const CHAT_TOOL_NAMES = new Set(CHAT_TOOLS.map((t) => t.name));

const text = (t: Line, isError = false) => ({ content: [{ type: "text", text: t }], isError });

/**
 * The person whose own message the turn of the engine making the call answers, or null: that turn is found by the
 * engine's own folder and must answer a message of the person the Hub named, never another turn running in the same
 * chat, such as a fix beside a person's message (CH16 X43).
 */
async function ownMessage(sql: SQL, ctx: McpContext): Promise<number | null> {
  if (ctx.person === undefined || ctx.person === null || ctx.chat === null) return null;
  const turn = await turnIn(sql, ctx.chat, ctx.folder);
  return turn.message !== null && turn.asker === Number(ctx.person) ? turn.asker : null;
}

/** The chat a tool acts on: one of the person's own, by its name, or the chat the turn runs in. */
async function target(sql: SQL, ctx: McpContext, person: number, name: unknown): Promise<ChatRow | Line> {
  if (typeof name !== "string" || !name.trim()) return (await chatOf(sql, ctx.chat!))!;
  const rows = await sql`select * from chats where person = ${person} and name_key = ${nameKey(name)}` as ChatRow[];
  return rows[0] ?? line("chatNotFound", { chat: name });
}

/**
 * Whether the chat asks for a new one on Telegram while its bot has topics off, asked of Telegram now (CH02). Only the
 * main machine holds the bot's token; elsewhere, and when Telegram does not answer, the chat's making finds it out.
 */
async function topicsOff(ctx: McpContext, sql: SQL): Promise<boolean> {
  if ((await chatOf(sql, ctx.chat!))?.platform !== "telegram") return false;
  const { appFor, tokenOf } = await import("../chat/runtime.ts");
  const token = tokenOf(ctx.home, "telegram");
  return token !== null && !(await appFor(ctx.home, "telegram", token).topicsOn().catch(() => true));
}

export async function chatTool(ctx: McpContext | undefined, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!ctx || ctx.chat === null) return text(line("mcpNoChat"), true);
  const clock = ctx.clock ?? systemClock;
  const sql = connect(ctx.home, machineLogin(thisMachine(ctx.home)), undefined, 1);
  try {
    const person = await ownMessage(sql, ctx);
    if (person === null) return text(line("mcpOwnMessage"), true);
    const deps = { sql, settingsFile: ctx.home.settings, clock };
    const at = clock.now();
    if (name === "chat_new") {
      if (await topicsOff(ctx, sql)) return text(line("topicsOff"), true);
      try {
        const proposal = { person, from: ctx.chat, name: args.name, brief: args.brief, machine: args.machine, setup: args.setup };
        if (args.question !== undefined) {
          const q = (await sql`select * from questions where id = ${Number(args.question)}` as QuestionRow[])[0];
          if (!q || q.kind !== "new-chat" || Number(q.chat) !== Number(ctx.chat) || Number(q.person) !== Number(person) || q.state !== "open") return text(line("questionUnknownKind", { kind: "new-chat" }), true);
          await correct(deps, q.id, { proposal });
          return text(line("mcpNewAsked", { question: q.id, quiet: QUIET }));
        }
        const id = await ask(deps, { chat: ctx.chat, person, kind: "new-chat", proposal }, at);
        return text(line("mcpNewAsked", { question: id, quiet: QUIET }));
      } catch (e) { if (e instanceof QuestionRefused) return text(e.said, true); throw e; }
    }
    if (name === "chat_find") return await find(ctx, sql, person, args);
    if (name === "chat_harvest") return await harvest(ctx, sql, person, args, at);
    const chat = await target(sql, ctx, person, args.chat);
    if (typeof chat === "string") return text(chat, true);
    const asked = async (kind: RequestKind, extra: Record<string, unknown> = {}) => {
      await request(sql, { chat: chat.id, kind, person, from: ctx.chat, args: extra, at });
      return text(line("mcpChatAsked", { chat: chat.name, quiet: QUIET }));
    };
    switch (name) {
      case "chat_archive":
        if (chat.general) return text(line("chatGeneralStays", { chat: chat.name }), true);
        if (chat.state !== "open") return text(line("chatNotOpen", { chat: chat.name }), true);
        return await asked("archive");
      case "chat_reopen":
        if (chat.state !== "archived") return text(line("chatNotArchived", { chat: chat.name }), true);
        return await asked("reopen");
      case "chat_rename": {
        const wanted = typeof args.name === "string" ? args.name.trim() : "";
        const refused = renameRefusal(chat, wanted);
        if (refused) return text(refused, true);
        return await asked("rename", { name: wanted });
      }
      case "chat_compact":
        if (chat.state !== "open") return text(line("chatNotOpen", { chat: chat.name }), true);
        return await asked("compact", { by: "person", keep: typeof args.keep === "string" ? args.keep : "" });
      case "chat_reconnect":
        if (!chat.gone_at) return text(line("chatNotGone", { chat: chat.name }), true);
        return await asked("reconnect");
      case "chat_retry":
        if (!(await sql`select 1 from chat_steps where chat = ${chat.id} and state in ('failed', 'unknown')`).length) return text(line("chatNothingToRetry", { chat: chat.name }), true);
        return await asked("retry");
      case "chat_delete":
        try {
          await ask(deps, { chat: ctx.chat, person, kind: "delete", proposal: { chat: chat.id } }, at);
          return text(line("mcpDeleteAsked", { quiet: QUIET }));
        } catch (e) { if (e instanceof QuestionRefused) return text(e.said, true); throw e; }
      case "chat_change": return await change(deps, ctx, chat, person, args, at);
    }
    return text(line("mcpUnknownTool", { tool: name }), true);
  } finally {
    await sql.close().catch(() => {});
  }
}

/**
 * A change of a chat's preset (EN15 EN34): with nothing named, what it runs on and which presets there are. A preset
 * named is a question with Approve, whose yes asks the chats for the change, which they apply from the next reply, an
 * engine change after a handover (EN22). A model or an effort names the presets that fit, for the agent to offer; with
 * none, the question asks to make a copy of the chat's preset with the change and switch to it, one yes for both.
 */
async function change(deps: KindDeps, ctx: McpContext, chat: ChatRow, person: number, args: Record<string, unknown>, at: Date): Promise<Record<string, unknown>> {
  const sql = deps.sql;
  const agents = readSettings(ctx.home.settings).agents;
  // A chat whose approved setup is gone can still be given one that is there (EN12 EN15).
  const now = activeSetup(agents, chat);
  const words = (k: string) => (typeof args[k] === "string" && (args[k] as string).trim() ? (args[k] as string).trim() : undefined);
  if (!now && !words("setup")) return text(chat.preset ? line("lineSetupGone", { name: chat.name }) : line("lineNoPreset"), true);
  if (now && !words("setup") && !words("model") && !words("effort")) {
    // Only the efforts its engine listed for the model: the Hub keeps no list of its own (EN25).
    const listed = await cachedEfforts(sql, now.preset, now.model, chat.machine);
    return text(line("mcpSetupOffersWhole", { chat: chat.name, setup: presetName(now.preset), model: now.model, effort: now.preset.effort,
      efforts: listed?.length ? listed.join(", ") : line("mcpEffortsUnlisted"), presets: agents.presets.map(presetName).join(", ") }));
  }
  let asked: Asked;
  if (words("setup")) {
    const named = presetNamedBy(agents, words("setup")!);
    if ("refused" in named) return text(line("lineSetupChangeRefused", { chat: chat.name, reason: named.refused }), true);
    asked = { preset: presetId(named.preset) };
  } else {
    // Another model or effort is another preset: one that fits is offered first, else a copy is asked for (EN34). It is
    // weighed against where the chat is going, a change still open, as such a change is worked out after it (EN15 EN22).
    const going = (await sql`select args from requests where chat = ${chat.id} and kind = 'change' and state = 'open' and args->>'fallback' is null
                             order by id desc limit 1` as { args: { preset?: string } }[])[0]?.args.preset;
    const base = (going && findPreset(agents, going)) || now!.preset;
    const want = { model: words("model") ?? base.model, effort: words("effort") ?? base.effort };
    if (!effortNamed(base.engine, want.effort)) return text(line("lineSetupChangeRefused", { chat: chat.name, reason: line("whyEffortName") }), true);
    const fits = presetsFitting(agents, base, want);
    if (fits.length) return text(line("mcpChangeFits", { presets: fits.map(presetName).join(", ") }));
    asked = { copy: copyOf(base, want) };
  }
  // A question with Approve, never the change itself; a newer choice of the same chat edits the question still open (EN15 AP13 AP14).
  const proposal = { chat: chat.id, asked: { ...asked } };
  try {
    const open = (await sql`select id from questions where kind = 'setup-change' and state = 'open' and person = ${person} and (subject->>'chat')::bigint = ${chat.id}` as { id: number }[])[0];
    if (open) await correct(deps, Number(open.id), { proposal });
    else await ask(deps, { chat: ctx.chat!, person, kind: "setup-change", proposal }, at);
  } catch (e) { if (e instanceof QuestionRefused) return text(e.said, true); throw e; }
  return text(line("mcpChangeAsked", { chat: chat.name, quiet: QUIET }));
}

/** How much of each match an agent reads: enough to answer from, in an answer of a few thousand words at most (CH65). */
const FOUND = { before: 300, after: 900, most: 12 };

/**
 * What was said in the person's own chats, by its words (CH65): the Board's search (BD71) over their chats alone,
 * without the message that asks. Each match is marked as data, since a message may quote a mail; a chat that reads one
 * where outside words may stand holds them from then on (ML41).
 */
async function find(ctx: McpContext, sql: SQL, person: number, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const words = typeof args.words === "string" ? args.words : "";
  const turn = await turnIn(sql, ctx.chat!, ctx.folder);
  const found = await searchMessages(sql, words, { person, except: turn.message!, ...FOUND });
  if (!found.hits.length) return text(line("mcpFindNone", { words: found.query }));
  if (found.hits.some((h) => h.outside)) await holdsOutside(sql, ctx.chat!);
  const zone = readSettings(ctx.home.settings).settings.timeZone;
  const hits = found.hits.map((h) => `${line(h.answer ? "mcpFindAnswer" : "mcpFindMessage", { chat: h.name, time: shownTime(h.at, zone) })}\n${marked(h.snippet)}`);
  return { content: [{ type: "text", text: [line("mcpFindHead"), ...hits, ...(found.more ? [line("mcpFindMore", { n: FOUND.most })] : [])].join("\n\n") }], isError: false };
}

/**
 * A person's ask to harvest the chat the turn runs in, in any words (HV02): the Hub's own harvest, asked of the chats,
 * which say at once that it runs, or that it runs again from a point or with a model, or, in a chat set to never
 * harvest, where to change that, and then harvest nothing (HV26 HV38 HV05 HV06).
 */
async function harvest(ctx: McpContext, sql: SQL, person: number, args: Record<string, unknown>, at: Date): Promise<Record<string, unknown>> {
  const chat = (await chatOf(sql, ctx.chat!))!;
  const words = (k: string) => (typeof args[k] === "string" && (args[k] as string).trim() ? (args[k] as string).trim() : undefined);
  const point = words("from");
  // A date alone is that day's start in the household's zone.
  const from = point === undefined ? null : /^\d{4}-\d{2}-\d{2}$/.test(point) ? timeOn(point, "00:00", readSettings(ctx.home.settings).settings.timeZone) : new Date(point);
  if (from && Number.isNaN(from.getTime())) return text(line("mcpHarvestBadPoint", { point: point! }), true);
  const model = words("model");
  await request(sql, { chat: chat.id, kind: "harvest", person, from: ctx.chat, at, args: { by: "person", ...(from ? { from: from.toISOString() } : {}), ...(model ? { model } : {}) } });
  return harvestModeOf(chat, readSettings(ctx.home.settings).settings) === "never" ? text(line("mcpHarvestNever"), true) : text(line("mcpHarvestAsked"));
}

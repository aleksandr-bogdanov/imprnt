import { turnIn } from "../chat/asker.ts";
import { ask, QuestionRefused } from "../chat/questions.ts";
import type { ChatRow } from "../chat/posts.ts";
import { systemClock } from "../clock.ts";
import { machineLogin } from "../home.ts";
import { thisMachine } from "../machines/joined.ts";
import type { HubTool, McpContext } from "../mcp/server.ts";
import { readSettings } from "../settings/settings.ts";
import { connect } from "../store/postgres.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { addWorker, chooseSetup, stopWorker, words, type WorkerRow } from "./workers.ts";
import { chainStops, linkOf, nextLink } from "../messages/messages.ts";

// The Hub's worker tool, `hub_worker` (page 209): a chat's model starts a worker for one job, lists its chat's workers,
// or stops one, always of the chat whose turn calls it and no other (WK08). Start writes the worker's row and answers
// at once; the machine it runs on takes it from there (WK01). A worker the person did not ask for is proposed with
// Approve and Withdraw, and only the press starts it (WK07). A worker's own server has no such tool (WK19).

export const WORKER_TOOL: HubTool = {
  name: "hub_worker",
  description: line("mcpWorkerAbout"),
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["start", "list", "stop"], description: line("mcpWorkerAction") },
      task: { type: "string", description: line("mcpWorkerTask") },
      setup: { type: "string", description: line("mcpWorkerSetup") },
      model: { type: "string", description: line("mcpWorkerModel") },
      machine: { type: "string", description: line("mcpWorkerMachine") },
      proposed: { type: "boolean", description: line("mcpWorkerProposed") },
      worker: { type: "string", description: line("mcpWorkerName") },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

const said = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });

const STATES: Record<WorkerRow["state"], LineKey> = { waiting: "workerStateWaiting", working: "workerStateWorking", done: "workerStateDone", failed: "workerStateFailed", stopped: "workerStateStopped" };

export async function workerTool(ctx: McpContext | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  // A worker starts no workers, councils or messages (WK19).
  if (ctx?.worker != null) return said(line("mcpWorkerNotHere"), true);
  if (!ctx || ctx.chat === null) return said(line("mcpNoChat"), true);
  const clock = ctx.clock ?? systemClock;
  const sql = connect(ctx.home, machineLogin(thisMachine(ctx.home)), undefined, 1);
  try {
    const chat = (await sql`select * from chats where id = ${ctx.chat}` as ChatRow[])[0];
    if (!chat) return said(line("mcpNoChat"), true);
    const at = clock.now();
    if (args.action === "list") {
      // A council's seats are its own, never the chat's workers (CO36).
      const rows = await sql`select * from workers where chat = ${chat.id} and council is null order by id` as WorkerRow[];
      if (!rows.length) return said(line("mcpWorkerNone"));
      return said(rows.map((w) => line("mcpWorkerItem", { name: w.name, state: line(STATES[w.state]), task: w.task })).join("\n"));
    }
    if (args.action === "stop") {
      const name = words(args.worker) ?? "";
      const w = (await sql`select * from workers where chat = ${chat.id} and name = ${name} and council is null` as WorkerRow[])[0];
      if (!w) return said(line("mcpWorkerUnknown", { name }), true);
      return (await stopWorker(sql, w.id, "chat", at)) ? said(line("mcpWorkerStopAsked", { name: w.name })) : said(line("mcpWorkerEnded", { name: w.name }), true);
    }
    if (args.action !== "start") return said(line("mcpWorkerBadAction"), true);
    const task = words(args.task);
    if (!task) return said(line("mcpWorkerNoTask"), true);
    const asked = { setup: words(args.setup), model: words(args.model), machine: words(args.machine) };
    // The person whose request this turn answers, from the open turn of the engine making the call as the store holds
    // it, a carried-on one included: their request is the permission (X11 X43); with none, a worker is only proposed.
    const turn = await turnIn(sql, chat.id, ctx.folder);
    const person = turn.asker;
    // A worker is one hop of the chain its turn is in, and counts toward the chain's total as it is made (WK29 AM12
    // AM25); one the chain cannot take now is not even proposed.
    const link = nextLink(turn.message === null ? null : await linkOf(sql, turn.message));
    const s = readSettings(ctx.home.settings).settings;
    const stops = await chainStops(sql, link, s, false);
    if (stops) return said(line("mcpWorkerRefused", { reason: stops }), true);
    // Proposed by the chat itself, or started by a turn no person's message started: a question, and only Approve starts it (WK07).
    if (args.proposed === true || person === null) {
      const to = person ?? (await sql`select person from chats where id = ${chat.id}` as { person: number }[])[0]!.person;
      try {
        await ask({ sql, settingsFile: ctx.home.settings, clock }, { chat: chat.id, person: Number(to), kind: "worker", proposal: { chat: chat.id, task, ...asked, asker: person, chain: link.chain, hop: link.hop } }, at);
      } catch (e) {
        if (e instanceof QuestionRefused) return said(e.said, true);
        throw e;
      }
      return said(line("mcpWorkerProposedAsked"));
    }
    const c = await chooseSetup(sql, readSettings(ctx.home.settings).agents, chat, asked, thisMachine(ctx.home), at);
    if ("refused" in c) return said(line("mcpWorkerRefused", { reason: c.refused }), true);
    const name = await sql.begin((tx) => addWorker(tx, chat, task, c, person, at, link, s));
    if (name === null) return said(line("mcpNoChat"), true);
    return typeof name === "string" ? said(line("mcpWorkerStarted", { name, task })) : said(line("mcpWorkerRefused", { reason: name.refused }), true);
  } finally {
    await sql.close().catch(() => {});
  }
}

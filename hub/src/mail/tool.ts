import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { turnIn } from "../chat/asker.ts";
import { systemClock } from "../clock.ts";
import { machineLogin } from "../home.ts";
import { thisMachine } from "../machines/joined.ts";
import type { HubTool, McpContext } from "../mcp/server.ts";
import { connect } from "../store/postgres.ts";
import { line } from "../text/catalog.ts";
import { askMail } from "./ask.ts";

// The Hub's mail tool, `mail`: a chat's agent uses its person's mailboxes, only while it answers that person (ML04). The
// person comes from the turn the call belongs to, never from the agent, and the main machine does the work.

const text = (about: string) => ({ type: "string", description: about });

export const MAIL_TOOL: HubTool = {
  name: "mail",
  description: line("mcpMailAbout"),
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["find", "open", "attachment", "done", "drop", "move", "undo", "check", "words", "remember", "forget", "matters", "matter", "unmatter", "old", "draft"], description: line("mcpMailAction") },
      mail: { type: "integer", description: line("mcpMailMail") },
      words: text(line("mcpMailWords")), from: text(line("mcpMailFrom")), to: text(line("mcpMailTo")), name: text(line("mcpMailName")),
      folder: text(line("mcpMailFolder")), chat: text(line("mcpMailChat")), says: text(line("mcpMailSays")), number: { type: "integer", description: line("mcpMailNumber") },
      mails: { type: "array", items: { type: "integer" }, description: line("mcpMailMails") }, order: { type: "string", enum: ["newest", "oldest"], description: line("mcpMailOrder") }, again: { type: "boolean", description: line("mcpMailAgain") },
      text: text(line("mcpMailText")),
      keep: { type: "boolean", description: line("mcpMailKeep") }, closed: { type: "boolean", description: line("mcpMailClosed") },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

/** How long a call waits: a search opens every folder. */
const WAIT_SECONDS = 180;

const said = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });

export async function mailTool(ctx: McpContext | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!ctx || ctx.chat === null) return said(line("mcpNoChat"), true);
  const sql = connect(ctx.home, machineLogin(thisMachine(ctx.home)), undefined, 1);
  try {
    // Their own request, or the reply to their own errand (X43).
    const turn = await turnIn(sql, ctx.chat, ctx.folder);
    const person = turn.asker ?? turn.continues;
    const owner = (await sql`select person from chats where id = ${ctx.chat}` as { person: number }[])[0]?.person;
    if (person === null || person !== Number(owner)) return said(line("mcpMailNotTheirs"), true);
    // Before the answer is read, so no removal slips in between (ML41).
    if (["find", "open", "attachment", "check", "words"].includes(String(args.action))) await sql`update chats set holds_mail = true where id = ${ctx.chat}`;
    // Only what the tool names: the Hub's own asks are not the agent's.
    if (!(MAIL_TOOL.inputSchema.properties as { action: { enum: string[] } }).action.enum.includes(String(args.action))) return said(line("mailAskWhat"), true);
    const got = await askMail({ sql, clock: ctx.clock ?? systemClock }, { person, chat: ctx.chat }, { ...args, action: String(args.action) }, WAIT_SECONDS);
    if ("why" in got) return said(got.why, true);
    if (!got.file) return said(got.text);
    // In the turn's own folder, which goes with the turn.
    const path = join(ctx.folder!, `mail-${args.mail}-${basename(got.file.name).replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(-100)}`);
    mkdirSync(ctx.folder!, { recursive: true });
    writeFileSync(path, Buffer.from(got.file.base64, "base64"));
    return said(line("mailAskSaved", { path }));
  } finally { await sql.close().catch(() => {}); }
}

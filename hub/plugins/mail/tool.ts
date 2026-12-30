import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { connect, holdsOutside, line, machineLogin, namedFile, systemClock, thisMachine, turnIn, type HubTool, type McpContext } from "imprnt-hub/plugin";
import { askMail } from "./ask.ts";
import { sizeWords } from "./content.ts";
import { MOST_MAIL } from "./smtp.ts";

// The Hub's mail tool, `mail`: a chat's agent uses its person's mailboxes, only while it answers that person (ML04). The
// person comes from the turn the call belongs to, never from the agent, and the main machine does the work.

const ACTIONS = ["find", "open", "attachment", "done", "move", "undo", "words", "remember", "forget", "instructions", "matters", "matter", "unmatter", "old", "draft"];
const text = (about: string) => ({ type: "string", description: about });

export const mailToolSpec = (): HubTool => ({
  name: "mail",
  description: line("mcpMailAbout"),
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ACTIONS, description: line("mcpMailAction") },
      mail: { type: "integer", description: line("mcpMailMail") },
      words: text(line("mcpMailWords")), from: text(line("mcpMailFrom")), to: text(line("mcpMailTo")), name: text(line("mcpMailName")),
      folder: text(line("mcpMailFolder")), chat: text(line("mcpMailChat")), mailbox: text(line("mcpMailMailbox")), says: text(line("mcpMailSays")), number: { type: "integer", description: line("mcpMailNumber") },
      mails: { type: "array", items: { type: "integer" }, description: line("mcpMailMails") }, order: { type: "string", enum: ["newest", "oldest"], description: line("mcpMailOrder") }, again: { type: "boolean", description: line("mcpMailAgain") }, open: { type: "boolean", description: line("mcpMailOpen") },
      text: text(line("mcpMailText")),
      files: { type: "array", items: { type: "string" }, description: line("mcpMailFiles") },
      keep: { type: "boolean", description: line("mcpMailKeep") },
    },
    required: ["action"],
    additionalProperties: false,
  },
});

/** How long a call waits: a search opens every folder. */
const WAIT_SECONDS = 180;

/** More than any host takes, so not worth handing to the main machine, which knows what this one does. */
const MOST_NAMED = 100 * 1024 * 1024;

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
    if (["find", "open", "attachment", "words"].includes(String(args.action))) await holdsOutside(sql, ctx.chat);
    // Only what the tool names: the Hub's own asks are not the agent's.
    if (!ACTIONS.includes(String(args.action))) return said(line("mailAskWhat"), true);
    // Read here, on the chat's own machine, before the turn's folder goes.
    let files: { name: string; base64: string }[] | undefined;
    if (args.action === "draft" && args.files != null) {
      files = [];
      let size = 0;
      for (const path of [args.files].flat().map(String)) {
        const file = namedFile(path, ctx.folder);
        if (!file) return said(line("mailDraftNoFile", { path }), true);
        if ((size += file.bytes.length) > MOST_NAMED) return said(line("mailDraftBig", { size: sizeWords(size), most: sizeWords(MOST_MAIL) }), true);
        files.push({ name: file.name, base64: Buffer.from(file.bytes).toString("base64") });
      }
    }
    const got = await askMail({ sql, clock: ctx.clock ?? systemClock }, { person, chat: ctx.chat }, { ...args, action: String(args.action), files }, WAIT_SECONDS);
    if ("why" in got) return said(got.why, true);
    if (!got.file) return said(got.text);
    // In the turn's own folder, which goes with the turn.
    const path = join(ctx.folder!, `mail-${args.mail}-${basename(got.file.name).replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(-100)}`);
    mkdirSync(ctx.folder!, { recursive: true });
    writeFileSync(path, Buffer.from(got.file.base64, "base64"));
    return said(line("mailAskSaved", { path }));
  } finally { await sql.close().catch(() => {}); }
}

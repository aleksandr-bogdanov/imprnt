import { line, type HubPlugin, type Item } from "imprnt-hub/plugin";
import { mailView, pressMail } from "./board.ts";
import { boxName, mailboxes } from "./boxes.ts";
import { mailLine, mailStatus } from "./check.ts";
import { mailsFor } from "./hand.ts";
import { MAIL_LINES, MAIL_WARNINGS } from "./lines.ts";
import { MailRuns } from "./run.ts";
import { MAIL_PASSING, MAIL_SCHEMA, MAIL_TABLES, MAILBOX_TABLES } from "./schema.ts";
import { mailTool, mailToolSpec } from "./tool.ts";

// Mail as a plugin (page 224): everything the Hub gets of it is named here, and the Hub knows of mail nowhere else.

export default {
  name: "Mail",
  about: "Tells you about each new mail in the chat it belongs to, and moves it to its folder once you press Done",
  lines: MAIL_LINES,
  warnings: MAIL_WARNINGS,
  store: { schema: MAIL_SCHEMA, tables: MAILBOX_TABLES, chatTables: MAIL_TABLES, never: MAIL_PASSING },
  start: (d) => new MailRuns(d),
  tools: () => [{ ...mailToolSpec(), call: mailTool }],
  steps: {
    "mail:find": ["stepMailFind", "words"], "mail:open": ["stepMailOpen"], "mail:attachment": ["stepMailFile", "name"], "mail:done": ["stepMailDone"], "mail:drop": ["stepMailDrop"],
    "mail:move": ["stepMailMove", "folder"], "mail:undo": ["stepMailUndo"], "mail:words": ["stepMailWords"],
    "mail:remember": ["stepMailRemember"], "mail:forget": ["stepMailForget"], "mail:instructions": ["stepMailInstructions"], "mail:matters": ["stepMailMatters"], "mail:matter": ["stepMailMatter"], "mail:unmatter": ["stepMailUnmatter"],
    "mail:old": ["stepMailOld"], "mail:draft": ["stepMailDraft"],
  },
  lineTypes: [["typeMailLine", "typeMailLine"], ["typeMailTold", "typeMailTold"], ["mailRefusedLine", "typeMailRefused"]],
  general: ["mailRefusedLine"],
  bring: mailsFor,
  settings: { view: mailView, press: pressMail },
  status: async (sql, page) => (await mailStatus(sql)).map((m): Item => ({ id: `mailbox:${m.id}`, title: m.mailbox, lines: [mailLine(page, m)], controls: [] })),
  secrets: async (sql) => new Map((await mailboxes(sql)).map((b) => [`${b.person}/${b.id}`, line("secretMailboxOf", { mailbox: boxName(b) })])),
} satisfies HubPlugin;

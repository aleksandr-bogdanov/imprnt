import { type HubPlugin } from "imprnt-hub/plugin";
import { bringNow } from "./bring.ts";
import { REMINDER_LINES } from "./lines.ts";
import { REMINDER_SCHEMA, REMINDER_TABLES } from "./schema.ts";
import { sendDue } from "./send.ts";
import { reminderTool, reminderToolSpec } from "./tool.ts";

// Reminders as a plugin (page 226): everything the Hub gets of it is named here, and the Hub knows of reminders nowhere else.

export default {
  name: "Reminders",
  about: "Reminds you in a chat when you ask, and offers reminders for the dates in your letters",
  lines: REMINDER_LINES,
  store: { schema: REMINDER_SCHEMA, chatTables: REMINDER_TABLES },
  start: (d) => ({ tick: () => sendDue(d) }),
  tools: () => [{ ...reminderToolSpec(), call: reminderTool }],
  steps: { reminders: ["stepReminders"] },
  bring: bringNow,
} satisfies HubPlugin;

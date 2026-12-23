import { expect, test } from "bun:test";
import type { TurnEvent } from "../engines/driver.ts";
import { DRIVERS, SESSIONS } from "../engines/engines.ts";
import { eventSanitizer } from "../engines/record.ts";
import type { Speaker } from "../engines/session.ts";
import { cleaned } from "../secrets/redact.ts";
import { DEFAULTS } from "../settings/settings.ts";
import { viewOf, type CardEvent, type CardRow, type Choices } from "./cards.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { cardTexts, stepLine } from "./steps.ts";

// Page 202's steps, from what each engine really writes on its stream to the card's text.

type Wire = Record<string, unknown>;

/** What the card keeps of a stream's lines: each through its engine's reader and the Hub's redaction, as a turn does it. */
async function kept(read: (m: Wire) => TurnEvent[] | Promise<TurnEvent[]>, lines: Wire[], filter = (e: TurnEvent[]) => e): Promise<CardEvent[]> {
  const sanitize = eventSanitizer(), forCard = cardTexts();
  const out: CardEvent[] = [];
  for (const m of lines) for (const e of filter(sanitize(await read(m)).events).map(forCard)) {
    if (e.kind === "tool") out.push(cleaned({ kind: "tool", name: e.name, ...(e.input ? { input: e.input } : {}) }) as CardEvent);
    if (e.kind !== "text") continue;
    const at = e.message === undefined ? -1 : out.findIndex((x) => x.message === e.message);
    const text = cleaned({ kind: "text", text: e.text, ...(e.message !== undefined ? { message: e.message } : {}) }) as CardEvent;
    if (at < 0) out.push(text); else out[at] = text;
  }
  return out;
}

/** One line of Every step: the step, what it was given, and how many more came after it. */
const row = (key: LineKey, detail?: string, more?: number, slots: Record<string, string> = {}): string => {
  const step = line(key as "stepShell", slots as never);
  return detail === undefined ? line("cardTrailStep", { step }) : more ? line("cardTrailMore", { step, detail, count: more }) : line("cardTrailStepWith", { step, detail });
};

const START = Date.parse("2026-01-01T12:00:00Z");

/** The card of these steps, 70 s in: still working, with its answer landed, or stopped. */
function card(events: CardEvent[], detail: Choices["detail"], to: { answer?: string; stopped?: true; room?: number } = {}): string {
  const at = new Date(START), now = new Date(START + 70_000);
  const kept = { message: 1, chat: 1, started_at: at, events, last_step_at: now, reason: null, reason_limit: null, spoke: [], stop_asked: false, platform_id: null, shown: null, shown_state: null,
    edited_at: null, tries: 0, next_try_at: null, removed: false, hourglass: null, settled: false, stop_cause: null } as CardRow;
  return viewOf({ card: kept, message: { id: 1, outcome: to.stopped ? "stopped" : null, answer: to.answer ?? null, received_at: at, acked_at: at },
    posts: { any: to.answer !== undefined, delivered: to.answer !== undefined, deliveredAt: to.answer !== undefined ? now : null, tries: 0 } }, { detail, afterAnswer: "trail" }, DEFAULTS(), now, to.room ?? 1800)!.text;
}

/** The first line while the current step is this one. */
const now = (key: "stepShell" | "stepVaultSave"): string => line("cardStep", { step: line(key), time: "1m 10s" });

const claudeSays = (...content: Wire[]): Wire => ({ type: "assistant", message: { model: "claude-opus-4-8", content }, session_id: "s" });
const uses = (name: string, input: Wire = {}): Wire => ({ type: "tool_use", id: `toolu_${Math.random().toString(36).slice(2)}`, name, input });

/** A turn of 20 mixed calls as Claude Code writes it. */
const TWENTY: Wire[] = [
  claudeSays(uses("mcp__imprnt__rules")),
  claudeSays(uses("mcp__imprnt__search", { question: "garden watering plan" })),
  claudeSays(uses("mcp__imprnt__search", { open: "home/garden-plan" })),
  claudeSays({ type: "text", text: "The plan is from May, so I will bring\nthe tasks up to date first." }),
  claudeSays(uses("mcp__whenful__list_tasks", { domain: "Garden" })),
  claudeSays(...["Water the tomatoes", "Trim the hedge", "Order compost", "Clean the pump", "Sow the lettuce", "Check the timer"].map((title, i) => uses("mcp__whenful__update_task", { id: i + 40, title }))),
  claudeSays(uses("Bash", { command: "du -sh ~/photos/garden", description: "Measure the garden photos folder" })),
  claudeSays(uses("Bash", { command: "ls -t ~/photos/garden | head", description: "List the newest garden photos" })),
  claudeSays(uses("Read", { file_path: "/home/hub/work/notes/pump-manual.pdf" })),
  claudeSays(uses("Read", { file_path: "/home/hub/work/notes/timer.txt" })),
  claudeSays(uses("Edit", { file_path: "/home/hub/work/notes/timer.txt", old_string: "6:00", new_string: "5:30" })),
  claudeSays(uses("WebSearch", { query: "drip irrigation timer settings July" })),
  claudeSays(uses("mcp__claude_ai_Google_Calendar__create_event", { summary: "Repair the pump" })),
  claudeSays(uses("mcp__hub__hub_worker", { action: "start", task: "Compare three pump prices" })),
  claudeSays(uses("mcp__hub__send_file", { path: "/home/hub/work/out/watering-table.pdf" })),
  claudeSays(uses("mcp__imprnt__save", { message: "Garden plan for July", notes: [] })),
  { type: "assistant", message: { model: "claude-opus-4-8", content: [{ type: "text", text: "All six tasks are up to date and the table is attached." }] }, session_id: "s" },
  { type: "result", subtype: "success", is_error: false, result: "All six tasks are up to date and the table is attached.", session_id: "s", usage: {} },
];

test("[PC17][PC18][PC31][PC32][PC13] a Claude Code turn of 20 mixed calls: each step says what it does and what it was given, the same in a row is one line, a note between steps is quoted and the answer is not repeated", async () => {
  const events = await kept((m) => DRIVERS["claude-code"].read(m), TWENTY);
  const steps = [
    row("stepVaultRules"),
    row("stepVaultSearch", "garden watering plan"),
    row("stepVaultNote", undefined, undefined, { note: "garden-plan" }),
    "• \"The plan is from May, so I will bring the tasks up to date first.\"",
    "• Whenful: listing tasks",
    "• Whenful: updating a task: Water the tomatoes and 5 more",
    "• Measure the garden photos folder",
    "• List the newest garden photos",
    row("stepRead", "pump-manual.pdf", 1),
    row("stepEdit", "timer.txt"),
    row("stepWeb", "drip irrigation timer settings July"),
    "• Google Calendar: creating an event: Repair the pump",
    row("stepWorkerStart", "Compare three pump prices"),
    row("stepSendFile", "watering-table.pdf"),
    row("stepVaultSave", "Garden plan for July"),
  ];
  const answer = "All six tasks are up to date and the table is attached.";
  expect(card(events, "trail", { answer }).split("\n")).toEqual([line("cardDoneCalls", { time: "1m 10s", count: 20 }), ...steps]);
  // The answer has no line before it is stored either.
  expect(card(events, "trail").split("\n")).toEqual([line("cardWorking", { time: "1m 10s" }), ...steps]);
  expect(card(events, "actions")).toBe(now("stepVaultSave"));
  expect(card(events, "full")).toBe(`${now("stepVaultSave")}\n${line("cardDetail", { detail: "Garden plan for July" })}`);
  // The newest text may be the answer, so the step before it stays the current one.
  expect(card(events.slice(0, 4), "actions")).toBe(line("cardStep", { step: line("stepVaultNote", { note: "garden-plan" }), time: "1m 10s" }));
  // A turn stopped after its last words keeps them: they answered nothing.
  expect(card(events.slice(0, 4), "trail", { stopped: true }).split("\n").at(-1)).toBe(steps[3]!);
  // Too little room keeps the newest lines and counts each step of a folded one.
  const small = card(events, "trail", { answer, room: 330 }).split("\n");
    expect(small.at(-1)).toBe(steps.at(-1)!);
  const shown = small.slice(2), hidden = steps.slice(0, steps.length - shown.length);
  expect(shown).toEqual(steps.slice(-shown.length));
  expect(small[1]).toBe(line("cardEarlier", { count: hidden.reduce((n, s) => n + 1 + Number(s.match(/ and (\d+) more$/)?.[1] ?? 0), 0) }))
  expect(hidden.length).toBeGreaterThan(0);
});

test("[PC17][PC18][PC31] Codex describes no command, so the card says it runs one and gives the command, out of its shell, only as the detail; each message before the last is a note", async () => {
  const speaker = SESSIONS.codex.speaker();
  const item = (method: string, item: Wire): Wire => ({ method, params: { threadId: "t", turnId: "u", item } });
  const tool = (it: Wire) => [item("item/started", { ...it, status: "inProgress" }), item("item/completed", { ...it, status: "completed" })];
  const events = await kept((m) => speaker.read(m, null), [
    item("item/completed", { type: "agentMessage", id: "i0", text: "I will look at the folder first." }),
    ...tool({ type: "commandExecution", id: "i1", command: "/bin/zsh -lc 'ls -la photos'", cwd: "/", commandActions: [] }),
    ...tool({ type: "commandExecution", id: "i2", command: "/bin/zsh -lc pwd", cwd: "/", commandActions: [] }),
    ...tool({ type: "mcpToolCall", id: "i3", server: "whenful", tool: "update_task", arguments: { title: "Trim the hedge" } }),
    ...tool({ type: "mcpToolCall", id: "i4", server: "imprnt", tool: "documents", arguments: { action: "find", question: "pump invoice" } }),
    ...tool({ type: "fileChange", id: "i5", changes: [{ path: "/work/notes/pump.md", kind: "update" }] }),
    { method: "turn/plan/updated", params: { plan: [] } }, { method: "turn/plan/updated", params: { plan: [] } },
    item("item/completed", { type: "agentMessage", id: "i6", text: "The folder holds 12 photos." }),
  ]);
  const lines = ["• \"I will look at the folder first.\"", row("stepShell", "ls -la photos", 1), "• Whenful: updating a task: Trim the hedge", row("stepDocumentFind", "pump invoice"), row("stepEdit", "pump.md"), line("cardTrailTimes", { step: line("stepPlan"), count: 2 })];
  expect(card(events, "trail", { answer: "The folder holds 12 photos." }).split("\n").slice(1)).toEqual(lines);
  expect(card(events.slice(0, 2), "actions")).toBe(now("stepShell"));
  expect(card(events.slice(0, 2), "full")).toBe(`${now("stepShell")}\n${line("cardDetail", { detail: "ls -la photos" })}`);
});

test("[PC17][PC31] OpenCode sends a text in pieces, which stay one note, and names a server's tool by the server it was handed", async () => {
  const speaker = SESSIONS.opencode.speaker();
  const io = { send() {}, capture: async () => "", request: async () => ({ result: {} }) };
  await speaker.open(io, { session: null, cwd: "/", preset: { engine: "opencode", model: "m", provider: "p", effort: "default", pays: "key" }, model: "m", keyed: true, servers: ["hub", "imprnt", "garden_tools"] });
  const update = (u: Wire): Wire => ({ method: "session/update", params: { sessionId: "s", update: u } });
  const said = (id: string, ...pieces: string[]) => pieces.map((text) => update({ sessionUpdate: "agent_message_chunk", messageId: id, content: { type: "text", text } }));
  const tool = (id: string, name: string, rawInput: Wire) => [
    update({ sessionUpdate: "tool_call", toolCallId: id, name, title: name, kind: "other", status: "pending", rawInput: {} }),
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", kind: "other", title: name, rawInput }),
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", kind: "other", title: name, rawOutput: {} }),
  ];
  const lines = [
    ...said("msg_01hx7k2m9q4r8t3v5w6y1z0abc", "Let me ", "look at ", "the beds."),
    ...tool("c1", "bash", { command: "ls beds", description: "Lists the garden beds" }),
    ...tool("c2", "garden_tools_get_bed", { name: "North bed" }),
    ...tool("c3", "imprnt_search", { question: "north bed" }),
    ...said("msg_01hx7k2m9q4r8t3v5w6y1z0abd", "The north ", "bed is dry."),
  ];
  const events = await kept((m) => speaker.read(m as never, null), lines, (e) => (speaker as Speaker).filter!(e));
  expect(events.filter((e) => e.kind === "text")).toHaveLength(2);
  expect(card(events, "trail", { answer: "The north bed is dry." }).split("\n").slice(1)).toEqual(["• \"Let me look at the beds.\"", "• Lists the garden beds", "• Garden Tools: getting the bed: North bed", row("stepVaultSearch", "north bed")]);
});

test("[PC17] a tool's name becomes plain words by one rule: its verb, what it acts on, and the app's name without what the engine or the tool adds to it", () => {
  const says = (name: string, input?: Wire) => stepLine({ kind: "tool", name, ...(input ? { input } : {}) });
  expect(Object.fromEntries([
    "mcp__whenful__get_schedule", "mcp__whenful__plan_my_day", "mcp__whenful__batch_create_tasks", "mcp__whenful__whoami", "mcp__linear-server__save_issue", "mcp__notion__notion-get-async-task",
    "mcp__google-sheets__sheets_update_values", "mcp__plugin_slack_slack__sendMessage", "mcp__shop__db_get", "mcp__weather__search", "ToolSearch", "whenful_update_task",
  ].map((n) => [n, says(n)]))).toEqual({
    mcp__whenful__get_schedule: "Whenful: getting the schedule", mcp__whenful__plan_my_day: "Whenful: planning my day", mcp__whenful__batch_create_tasks: "Whenful: creating tasks",
    mcp__whenful__whoami: "Whenful: using whoami", "mcp__linear-server__save_issue": "Linear: saving an issue", "mcp__notion__notion-get-async-task": "Notion: getting the async task",
    "mcp__google-sheets__sheets_update_values": "Google Sheets: updating values", mcp__plugin_slack_slack__sendMessage: "Slack: sending a message", mcp__shop__db_get: "Shop: getting the db",
    mcp__weather__search: "Weather: searching", ToolSearch: "searching the tool", whenful_update_task: "Whenful: updating a task",
  });
  expect(stepLine({ kind: "tool" })).toBe(line("stepTool"));
});

test("[PC17] every tool of the Hub and of Core has words of its own, for each of its actions", async () => {
  const { HUB_TOOLS } = await import("../mcp/server.ts");
  const { CHAT_TOOLS } = await import("../mcp/chat-tools.ts");
  const { WORKER_TOOL } = await import("../workers/tool.ts");
  const { COUNCIL_TOOL } = await import("../councils/tool.ts");
  const { MESSAGE_TOOL } = await import("../messages/tool.ts");
  const { MAIL_TOOL } = await import("../mail/tool.ts");
  // Core is reached through its server alone, so its tools and their actions are named here.
  const CORE = { save: [], search: [], rules: [], check: [], undo: [], harvest: ["start", "finish"], documents: ["add", "find", "open", "sent", "remove"], maintenance: ["start", "answer", "end"] };
  type Named = { name: string; inputSchema: unknown };
  const all: [string, Named][] = [...[...HUB_TOOLS, ...CHAT_TOOLS, WORKER_TOOL, COUNCIL_TOOL, MESSAGE_TOOL, MAIL_TOOL].map((t): [string, Named] => ["hub", t]), ...Object.entries(CORE).map(([name, actions]): [string, Named] => ["imprnt", { name, inputSchema: { properties: { action: { enum: actions } } } }])];
  const without = all.flatMap(([server, t]) => {
    const actions = ((t.inputSchema as any).properties?.action?.enum ?? []) as (string | undefined)[];
    return (actions.length ? actions : [undefined]).map((action) => stepLine({ kind: "tool", name: `mcp__${server}__${t.name}`, input: action ? { action } : {} })).filter((w) => /^(?:Hub|Imprnt): /.test(w) || w === line("stepTool")).map((w) => `${t.name}: ${w}`);
  });
  expect(without).toEqual([]);
});

test("[PC18][PC31] secrets leave the agent's own words and a tool's title, and a card kept without a text's words says there was a note", () => {
  const forCard = cardTexts();
  const parts = ["Using token=abc", "def123 at https://exam", "ple.com/x now"].map((text) => forCard({ kind: "text", text, message: "m" }));
  expect(parts.at(-1)).toEqual({ kind: "text", text: 'Using token="" at  now', message: "1" });
  const old: CardEvent[] = [{ kind: "text" }, { kind: "text" }, { kind: "tool", name: "Read", input: { file_path: "/a/b.md" } }, { kind: "text" }];
  expect(card(old, "trail", { answer: "Done." }).split("\n").slice(1)).toEqual([row("stepNote"), row("stepRead", "b.md")]);
  expect(card([{ kind: "tool", name: "mcp__whenful__create_task", input: { title: "Pay at https://pay.example/x?k=1" } }], "full")).toBe("Whenful: creating a task · 1m 10s\n↳ Pay at");
  // A long title is cut, in Every step more than under the current step.
  const long = [{ kind: "tool", name: "mcp__whenful__create_task", input: { title: "very ".repeat(100) } }] as CardEvent[];
  expect(card(long, "trail").split("\n")[1]!.length).toBeLessThan(160);
});

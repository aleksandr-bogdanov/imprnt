import type { TurnEvent } from "../engines/driver.ts";
import { redact } from "../secrets/redact.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { DOING } from "../text/catalog-steps.ts";

// What each step of a turn says on the card (page 202): the same words at every level, on every platform (PC17), what
// it was given (PC18), the agent's own words between steps (PC31), and the same step in a row as one line (PC32).

/** One step of the engine, as the card keeps it: a tool with what it was given, or a text's first words, `message` its number in the turn when it comes in pieces (PC04). */
export interface CardEvent { kind: "tool" | "text"; name?: string; input?: Record<string, unknown>; text?: string; message?: string }

/** Links and anything shaped like a token removed, on one line, as a step shows it (PC18). */
export const clean = (text: string): string => redact(text).replace(/\s+/g, " ").trim();

export const cut = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most - 3).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}...` : text);

const SHELL = new Set(["Bash", "shell", "bash"]);
const BUILT_IN: Record<string, LineKey> = {
  Read: "stepRead", read: "stepRead", Write: "stepWrite", write: "stepWrite",
  Edit: "stepEdit", MultiEdit: "stepEdit", NotebookEdit: "stepEdit", edit: "stepEdit", apply_patch: "stepEdit", patch: "stepEdit",
  Glob: "stepSearch", Grep: "stepSearch", LS: "stepSearch", glob: "stepSearch", grep: "stepSearch", list: "stepSearch",
  WebSearch: "stepWeb", web_search: "stepWeb", websearch: "stepWeb", WebFetch: "stepWebPage", webfetch: "stepWebPage",
  TodoWrite: "stepPlan", todowrite: "stepPlan", update_plan: "stepPlan",
};

/** Core's and the Hub's own tools, by action where a tool has several: the words, and the field that tells the most. */
const OWN: Record<string, [LineKey, string?]> = {
  "imprnt/search": ["stepVaultSearch", "question"], "imprnt/save": ["stepVaultSave", "message"], "imprnt/undo": ["stepVaultHistory", "note"],
  "imprnt/rules": ["stepVaultRules"], "imprnt/check": ["stepVaultCheck"], "imprnt/maintenance": ["stepVaultTidy"],
  "imprnt/harvest": ["stepVaultHarvest"], "imprnt/harvest:finish": ["stepVaultHarvestEnd"],
  "imprnt/documents:add": ["stepDocumentAdd", "message"], "imprnt/documents:find": ["stepDocumentFind", "question"], "imprnt/documents:open": ["stepDocumentOpen", "id"],
  "imprnt/documents:sent": ["stepDocumentSent", "id"], "imprnt/documents:remove": ["stepDocumentRemove", "id"],
  "hub/ask": ["stepAsk", "question"], "hub/sync": ["stepSync"], "hub/send_file": ["stepSendFile", "path"],
  "hub/hub_worker:start": ["stepWorkerStart", "task"], "hub/hub_worker:list": ["stepWorkerList"], "hub/hub_worker:stop": ["stepWorkerStop", "worker"],
  "hub/hub_council:start": ["stepCouncilStart", "question"], "hub/hub_council:continue": ["stepCouncilContinue", "council"],
  "hub/hub_council:inspect": ["stepCouncilInspect", "council"], "hub/hub_council:stop": ["stepCouncilStop", "council"],
  "hub/hub_message:send": ["stepMessageSend", "target"], "hub/hub_message:targets": ["stepMessageTargets"],
  "hub/chat_new": ["stepChatNew", "name"], "hub/chat_archive": ["stepChatArchive", "chat"], "hub/chat_reopen": ["stepChatReopen", "chat"],
  "hub/chat_rename": ["stepChatRename", "name"], "hub/chat_compact": ["stepChatCompact", "chat"], "hub/chat_harvest": ["stepChatHarvest"],
  "hub/chat_reconnect": ["stepChatReconnect", "chat"], "hub/chat_delete": ["stepChatDelete", "chat"], "hub/chat_retry": ["stepChatRetry", "chat"],
  "hub/chat_change": ["stepChatChange", "chat"],
  "hub/mail:find": ["stepMailFind", "words"], "hub/mail:open": ["stepMailOpen"], "hub/mail:attachment": ["stepMailFile", "name"], "hub/mail:done": ["stepMailDone"], "hub/mail:drop": ["stepMailDrop"],
  "hub/mail:move": ["stepMailMove", "folder"], "hub/mail:undo": ["stepMailUndo"], "hub/mail:check": ["stepMailCheck"], "hub/mail:words": ["stepMailWords"],
  "hub/mail:remember": ["stepMailRemember"], "hub/mail:forget": ["stepMailForget"], "hub/mail:matters": ["stepMailMatters"], "hub/mail:matter": ["stepMailMatter"], "hub/mail:unmatter": ["stepMailUnmatter"],
  "hub/mail:old": ["stepMailOld"], "hub/mail:draft": ["stepMailDraft"],
};

/** What a tool was given that a person recognizes, the most telling first. */
const TELLING = ["title", "name", "subject", "summary", "query", "question", "text", "command", "pattern", "file_path", "filePath", "notebook_path", "path", "url", "message"];
/** The fields that name a file, shown by its name alone, and Core's that name a note. */
const FILES = new Set(["file_path", "filePath", "notebook_path", "path"]);
const NOTES = new Set(["id", "note"]);

/** A file by its name, a vault note by its name with no ending; none when removing secrets left only the ending. */
function nameOf(path: string, note: boolean): string {
  const name = clean(path.split(/[\\/]/).filter(Boolean).at(-1) ?? "");
  if (/^\.\w{1,5}$/.test(name)) return "";
  return note || /(?:^|\/)wiki\//.test(path) ? name.replace(/\.md$/, "") : name;
}

/** The command itself, out of the shell call Codex wraps it in (`/bin/zsh -lc '...'`). */
const unwrapped = (command: string): string => command.match(/^\S*\/(?:ba|z)?sh -l?c (['"]?)([\s\S]+)\1$/)?.[2] ?? command;

function given(input: Record<string, unknown> | undefined, fields: string[]): string | null {
  for (const f of fields) {
    const v = input?.[f];
    if (typeof v !== "string") continue;
    const shown = FILES.has(f) || NOTES.has(f) ? nameOf(v, NOTES.has(f)) : clean(f === "command" ? unwrapped(v) : v);
    if (shown) return shown;
  }
  return null;
}

/**
 * A tool's server and its own name, as each engine names an MCP server's tool: `mcp__server__tool`, or `server_tool` as
 * OpenCode writes it. A tool of the engine's own has no server.
 */
function toolOf(name: string): { server: string | null; tool: string } {
  const mcp = name.match(/^mcp__(.+?)__(.+)$/) ?? name.match(/^([^_]+)_(.+)$/);
  return mcp ? { server: mcp[1]!, tool: mcp[2]! } : { server: null, tool: name };
}

const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** An app by its server's name: how an engine marks where the server came from, and "mcp" and "server", are no part of it. */
function appOf(server: string): string {
  const all = wordsOf(server.replace(/^(?:claude_ai|plugin)_/, ""));
  const own = all.filter((w) => !/^(?:mcp|server)$/i.test(w));
  return (own.length ? own : all).filter((w, i, a) => w.toLowerCase() !== a[i - 1]?.toLowerCase()).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
}

const LITTLE = /^(?:my|me|by|for|from|to|in|on|of|with|and|all|the|a|an)$/;
/** The verbs that act on what is there already, so on "the" one. */
const KNOWN = new Set(["getting", "reading", "searching", "checking", "looking at", "looking up", "showing", "viewing", "querying"]);

/** What a tool does, from its name alone: its verb first, then the rest of its words, with an article where one thing is meant (PC17). */
function doing(tool: string, app: string): string {
  let words = wordsOf(tool).map((w) => w.toLowerCase());
  const known = app.toLowerCase().split(" ");
  while (words.length > 1 && known.includes(words[0]!)) words = words.slice(1);
  const at = words.findIndex((w) => Object.hasOwn(DOING, w));
  if (at < 0) return line("stepUsing", { what: words.join(" ") });
  const verb = DOING[words[at]!]!;
  const rest = words.filter((w, i) => i !== at && !/^(?:batch|bulk)$/.test(w));
  if (!rest.length) return verb;
  const little = rest.findIndex((w) => LITTLE.test(w));
  const thing = rest[(little < 0 ? rest.length : little) - 1];
  const article = !thing || /[^s]s$/.test(thing) ? "" : KNOWN.has(verb) ? "the " : /^[aeiou]/.test(rest[0]!) ? "an " : "a ";
  return `${verb} ${article}${rest.join(" ")}`;
}

/** One step as the card says it: its words, what it was given, and what makes the next one the same step; null never folds. */
interface Step { words: string; detail: string | null; same: string | null; tool: boolean }

function stepOf(e: CardEvent): Step | null {
  if (e.kind === "text") {
    // A card kept by a Hub that stored no words of a text says only that there was one.
    if (e.text === undefined) return { words: line("stepNote"), detail: null, same: "note", tool: false };
    const words = clean(e.text);
    return words ? { words: line("stepWords", { words: cut(words, 160) }), detail: null, same: null, tool: false } : null;
  }
  const as = (words: string, detail: string | null = null, same = words): Step => ({ words, detail, same, tool: true });
  const name = e.name ?? "";
  if (SHELL.has(name)) {
    const said = typeof e.input?.description === "string" ? clean(e.input.description) : "";
    return said ? as(cut(said, 160)) : as(line("stepShell"), given(e.input, ["command"]));
  }
  if (Object.hasOwn(BUILT_IN, name)) return as(line(BUILT_IN[name]!), given(e.input, TELLING));
  const { server, tool } = toolOf(name);
  if (server === "imprnt" && tool === "search" && typeof e.input?.open === "string") {
    const note = nameOf(e.input.open, true);
    return as(note ? line("stepVaultNote", { note }) : line("stepVaultNoteAny"), null, "vault-note");
  }
  if (server === "imprnt" && tool === "undo" && e.input?.commit) return as(line("stepVaultUndo"));
  const own = OWN[`${server}/${tool}:${String(e.input?.action)}`] ?? OWN[`${server}/${tool}`];
  if (own) return as(line(own[0]), own[1] ? given(e.input, [own[1]]) : null);
  if (!wordsOf(tool).length) return as(line("stepTool"));
  if (server === null) return as(cut(doing(tool, ""), 100), given(e.input, TELLING));
  const app = appOf(server);
  return as(cut(line("stepApp", { app, what: doing(tool, app) }), 100), given(e.input, TELLING));
}

/** What one step is, in the card's words (PC17). */
export const stepLine = (e: CardEvent): string => stepOf(e)?.words ?? line("stepNote");

/**
 * The steps a card has to show. The answer is no step of it (PC31), and on every engine it is the newest text: until
 * it is known, the last text has no line, since only a later step shows it was no answer; once it is known, no text it
 * holds has one. A turn `over` with no answer keeps its last words.
 */
export function stepsOf(events: CardEvent[], answer: string | null, over: boolean): Step[] {
  const answered = clean(answer ?? "");
  const last = events.at(-1);
  const open = !over && last?.kind === "text" && (!answered || last.text === undefined);
  return (open ? events.slice(0, -1) : events).flatMap((e) => {
    const s = stepOf(e);
    return !s || (e.kind === "text" && e.text !== undefined && answered.includes(clean(e.text))) ? [] : [s];
  });
}

/** What the current step was given, under it (PC18). */
export const detailOf = (s: Step): string | null => (s.detail ? cut(s.detail, 300) : null);

/** The steps as lines, the same one in a row as one with its count (PC32), each line with how many steps it holds. */
export function trailOf(steps: Step[]): { text: Line; count: number }[] {
  const runs: { first: Step; detail: string | null; count: number }[] = [];
  for (const s of steps) {
    const run = runs.at(-1);
    if (run && s.same !== null && run.first.same === s.same) { run.count++; run.detail ??= s.detail; }
    else runs.push({ first: s, detail: s.detail, count: 1 });
  }
  return runs.map(({ first, detail, count }) => {
    const step = first.words;
    const more = first.tool ? count - 1 : 0;
    // A note's name is in its step's words already.
    const short = detail ? cut(detail, 120) : null;
    const text = short ? (more ? line("cardTrailMore", { step, detail: short, count: more }) : line("cardTrailStepWith", { step, detail: short }))
      : more ? line(first.same === "vault-note" ? "cardTrailAnd" : "cardTrailTimes", { step, count: first.same === "vault-note" ? more : count }) : line("cardTrailStep", { step });
    return { text, count };
  });
}

/** How much of a text the card keeps: more than it shows, so the answer is known by it. */
const KEPT = 300;

/**
 * A turn's texts as the card keeps them: the first part of each, secrets removed from the whole text so far, so one
 * that comes in pieces, as OpenCode sends it, stays one text and no secret is kept in halves (PC31). The card knows it
 * by its number in the turn: the engine's own ID of it is shaped like a token.
 */
export function cardTexts(): (e: TurnEvent) => TurnEvent {
  const whole = new Map<string, { id: string; text: string }>();
  return (e) => {
    if (e.kind !== "text") return e;
    const known = e.message === undefined ? undefined : whole.get(e.message) ?? { id: String(whole.size + 1), text: "" };
    if (known) { known.text += e.text; whole.set(e.message!, known); }
    return { kind: "text", text: redact(known?.text ?? e.text).slice(0, KEPT).replace(/[\uD800-\uDBFF]$/, ""), ...(known ? { message: known.id } : {}) };
  };
}

import type { SQL } from "bun";
import { ask, QuestionRefused } from "../chat/questions.ts";
import { systemClock, type Clock } from "../clock.ts";
import { machineLogin, type Home } from "../home.ts";
import { thisMachine } from "../machines/joined.ts";
import { pressed, told, workerAsking } from "../mcp/server.ts";
import { connect } from "../store/postgres.ts";
import { basename } from "node:path";
import { line, type Line } from "../text/catalog.ts";
import { relay } from "../text/out.ts";
import { ownYes } from "../chat/asker.ts";

// The door of a worker and of a chat to Core's MCP server (WK34 AM08 X08). A destructive yes passes
// without asking only in the open turn of this engine that answers the chat's own person's own message
// or its carry-on (X43 CH38). Every other chat turn asks the chat's person first, a fix and another
// person's message included, and so does a worker.
// The Hub claims the person's Approve press before forwarding; Withdraw or no press never reaches Core.
// Read the turn from the store on every call, since a kept session changes turns under one server (EN33).
// Questions name notes, documents and proposals using Core's titles, never IDs (X03). An unreadable title
// refuses the call unasked.

type Args = Record<string, unknown>;
const list = (v: unknown): Args[] => (Array.isArray(v) ? v.filter((x): x is Args => !!x && typeof x === "object") : []);

/** What a call to Core would do on a yes, by the IDs Core takes; null for a call that needs none. */
export type Yes = { notes: string[] } | { document: string } | { answers: { proposal: string; answer: string }[] };

export function yesIn(given: unknown, a: Args): Yes | null {
  // Named as Core reads a tool's name, and every yes counted, whatever else the note says.
  const name = String(given);
  if (name === "save") {
    const notes = list(a.notes).filter((n) => n.yes === true).map((n) => String(n.id ?? ""));
    return notes.length ? { notes } : null;
  }
  if (name === "documents" && a.action === "remove" && a.yes === true) return { document: String(a.id ?? "") };
  if (name === "maintenance" && a.action === "answer" && list(a.answers).length) {
    return { answers: list(a.answers).map((x) => ({ proposal: String(x.proposal ?? ""), answer: String(x.answer ?? "") })) };
  }
  return null;
}

/** What Core says of the vault: a note's title by its ID, and what a maintenance proposal changes, as a person reads it. */
export interface CoreWords { title(id: string): Promise<string | null>; proposal(id: string): Line | null }

/** A yes as its question shows it, by titles and Core's own words; null when Core cannot say one of them. */
export async function yesWords(y: Yes, core: CoreWords): Promise<Line | null> {
  if ("answers" in y) {
    const shown = y.answers.map((x) => { const what = core.proposal(x.proposal); return what === null ? null : line("workerYesAnswer", { what, answer: x.answer }); });
    return shown.every((x) => x !== null) ? line("workerYesAnswers", { answers: shown.join(", ") }) : null;
  }
  const titles = await Promise.all(("notes" in y ? y.notes : [y.document]).map((id) => core.title(id)));
  if (titles.some((t) => t === null)) return null;
  return "notes" in y ? line("workerYesRemoveNotes", { notes: titles.join(", ") }) : line("workerYesRemoveDocument", { document: titles[0]! });
}

/** A note's title: its first heading after its frontmatter; null when it has none. */
function headingOf(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const body = text.startsWith("---\n") ? text.slice(Math.max(text.indexOf("\n---", 3), 0)) : text;
  return /^# +(.+)$/m.exec(body)?.[1]?.trim() || null;
}

/** A note's title as Core's search opens it; null when Core opened none. */
export function titleIn(reply: unknown): string | null {
  try {
    const r = (reply as { result?: { isError?: boolean; content?: { text?: string }[] } }).result;
    return r && !r.isError ? headingOf((JSON.parse(String(r.content?.[0]?.text)) as { text?: unknown }).text) : null;
  } catch { return null; }
}

interface Shown { path: string; was: string | null; now: string | null }

/**
 * What a maintenance proposal changes, in words a person reads (X03): a line for its kind, which Core puts in the
 * proposal's ID after its number, filled with the titles of the notes it changes and the names of the files, read from
 * the proposal's own was and now. Never Core's description, which names notes by ID and files by path. Null for a kind
 * not known here, or a note with no title: such a yes is not asked.
 */
export function proposalShown(id: string, what: string, preview: Shown[]): Line | null {
  const kind = /^p\d+-(.+)$/.exec(id)?.[1];
  const subject = headingOf(preview.find((p) => headingOf(p.was))?.was);
  const gone = preview.filter((p) => p.now === null);
  const name = (p: Shown | undefined) => (p ? basename(p.path) : null);
  const all = <T>(xs: (T | null)[]): xs is T[] => xs.length > 0 && xs.every((x) => x !== null);
  switch (kind) {
    case "move": { const note = headingOf(gone[0]?.was); return note ? line("workerYesMove", { note }) : null; }
    case "delete": { const note = headingOf(gone[0]?.was); return note ? line("workerYesDelete", { note }) : null; }
    case "folder": { const notes = gone.map((p) => headingOf(p.was)); return all(notes) ? line("workerYesFolder", { notes: notes.join(", ") }) : null; }
    case "merge": {
      // Namesakes are the usual pair: one title then says it.
      const g = headingOf(gone[0]?.was);
      return !g || !subject ? null : g === subject ? line("workerYesMergeSame", { note: g }) : line("workerYesMerge", { gone: g, kept: subject });
    }
    case "rename": {
      const pairs = preview.filter((p) => p.was !== null && p.now !== null).map((p) => { const was = headingOf(p.was); const now = headingOf(p.now); return was && now ? line("workerYesRetitlePair", { was, now }) : null; });
      return all(pairs) ? line("workerYesRetitle", { pairs: pairs.join(", ") }) : null;
    }
    case "split": return subject ? line("workerYesSplit", { note: subject, count: preview.filter((p) => p.was === null).length + 1 }) : null;
    case "compact": return subject ? line("workerYesCompact", { note: subject }) : null;
    case "copy": return subject ? line("workerYesCopy", { note: subject }) : null;
    case "rules": return line("workerYesRules");
    case "synonym": {
      const p = preview[0];
      const was = new Set((p?.was ?? "").split("\n"));
      const joined = (p?.now ?? "").split("\n").filter((l) => !was.has(l)).map((l) => /^- (.+?) = (.+)$/.exec(l)).find((m) => m);
      return joined ? line("workerYesSynonym", { one: joined[1]!, other: joined[2]! }) : null;
    }
    case "keep": { const folder = /^keep (.+) as an area folder$/.exec(what)?.[1]; return folder ? line("workerYesKeep", { folder: basename(folder) }) : null; }
    case "unrecord": { const n = name(gone[0]); return n ? line("workerYesUnrecord", { name: n }) : null; }
    case "item": {
      const n = name(gone[0]);
      if (!n) return null;
      if (preview.some((p) => p.path.startsWith(".imprnt/"))) return line("workerYesControl", { name: n });
      const made = preview.filter((p) => p.was === null && headingOf(p.now));
      if (made.length) return line("workerYesItemNote", { name: n, note: headingOf(made[0]!.now)! });
      return preview.length === 1 ? line("workerYesScratch", { name: n }) : null;
    }
    default: return null;
  }
}

/** The proposals a reply of Core's maintenance names, each with what it changes as a person reads it, or null. */
export function proposalsIn(reply: unknown): { id: string; shows: Line | null }[] {
  try {
    const r = (reply as { result?: { content?: { text?: string }[] } }).result;
    const said = JSON.parse(String(r?.content?.[0]?.text)) as { proposals?: unknown };
    if (!Array.isArray(said.proposals)) return [];
    return said.proposals.filter((p): p is { id: string; what: string; preview?: unknown } => typeof p?.id === "string" && typeof p?.what === "string").map((p) => {
      const preview = (Array.isArray(p.preview) ? p.preview : []).filter((x): x is Shown => typeof x?.path === "string")
        .map((x) => ({ path: x.path, was: typeof x.was === "string" ? x.was : null, now: typeof x.now === "string" ? x.now : null }));
      return { id: p.id, shows: proposalShown(p.id, p.what, preview) };
    });
  } catch { return []; }
}

type Reply = (msg: Record<string, unknown>) => void;

/** How long the gate waits on the clock for Core to answer a lookup of its own before it asks nothing. */
export const LOOKUP_MS = 30_000;

/**
 * The gate's own lookups in Core, by IDs of its own that cannot be guessed, so no call of the engine's is ever taken
 * for one, and whose answers stay in the gate. Each ends with Core's answer, or with null once its deadline passes on
 * the clock or `ended` aborts: the gate stops, or Core is gone.
 */
export function lookups(send: (text: string) => void, clock: Clock, ended: AbortSignal) {
  const waiting = new Map<string, (reply: unknown) => void>();
  ended.addEventListener("abort", () => { for (const done of [...waiting.values()]) done(null); }, { once: true });
  return {
    call: (method: string, params: unknown): Promise<unknown> => new Promise((resolve) => {
      if (ended.aborted) return resolve(null);
      const id = `imprnt-hub-gate-${crypto.randomUUID()}`;
      const done = (reply: unknown) => { late(); waiting.delete(id); resolve(reply); };
      const late = clock.every(LOOKUP_MS, () => done(null));
      waiting.set(id, done);
      send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    }),
    /** Takes Core's answer to a lookup of the gate's own; false for any other message. */
    answered(msg: { id?: unknown } | null): boolean {
      const done = typeof msg?.id === "string" ? waiting.get(msg.id) : undefined;
      if (done) done(msg);
      return !!done;
    },
  };
}

/**
 * One call that needs a yes: its question asked in the worker's chat, and the call let through to Core only once
 * Approve was pressed and claimed; else the press as the Ask tool tells it, as the call's refusal.
 */
async function askFirst(ctx: GateContext & { clock: Clock }, sql: SQL, id: unknown, y: Yes, core: CoreWords, pass: () => void, reply: Reply): Promise<void> {
  const refused = (text: string) => reply({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
  // A worker's yes is always asked, so what it would do is read first; a chat's whenever its turn has no person as asker, so a
  // person's own yes goes on to Core with no lookup of its own.
  const what = ctx.worker !== undefined ? await yesWords(y, core) : null;
  if (ctx.worker !== undefined && what === null) return refused(line("workerYesUnread"));
  const w = await answering(sql, ctx);
  if (w === "own") return pass();
  if (!w) return refused(line("mcpNoChat"));
  const shows = what ?? await yesWords(y, core);
  if (shows === null) return refused(line("workerYesUnread"));
  let q: number;
  try {
    q = await ask({ sql, settingsFile: ctx.home.settings, clock: ctx.clock }, { chat: w.chat, person: w.person, kind: "vault-yes", shows, ...(w.name === null ? {} : { asks: w.name }) }, ctx.clock.now());
  } catch (e) {
    if (e instanceof QuestionRefused) return refused(e.said);
    throw e;
  }
  const row = await pressed(sql, q, ctx.clock, w.worker);
  if (row.state === "approved" && row.done_at) return pass();
  const said = told(row).content as { text: string }[];
  refused(said[0]!.text);
}

/**
 * A gate serves one worker, one chat's engine through all of its turns, or one restricted harvest. A chat's engine is
 * named by its folder, the one its turns' records name; an engine with none has no turn of its own.
 */
export type GateContext = { home: Home; harvest?: boolean } & ({ worker: number; chat?: undefined } | { chat: number; folder?: string; worker?: undefined } | { harvest: true; chat?: undefined; worker?: undefined });

/**
 * The chat's own person's own turn of this engine passes its yes; every other chat context asks the chat's person
 * first: a fix, another person's message, background work, or another engine's turn of the same chat (X43 CH38 AM08).
 */
async function answering(sql: SQL, ctx: GateContext): Promise<{ chat: number; person: number; name: string | null; worker?: number } | "own" | null> {
  if (ctx.worker !== undefined) {
    const w = await workerAsking(sql, ctx.worker);
    return w && w.person !== null ? { chat: w.chat, person: w.person, name: w.name, worker: w.id } : null;
  }
  if (ctx.chat === undefined) return null;
  if (await ownYes(sql, ctx.chat, ctx.folder ?? null)) return "own";
  const chat = (await sql`select person from chats where id = ${ctx.chat}` as { person: number }[])[0];
  return chat ? { chat: ctx.chat, person: Number(chat.person), name: null } : null;
}

/** A harvest can write only its own Core branch, never the live vault or another harvest (HV33 HV34). */
function harvestCalls() {
  let starting: unknown;
  let harvest: string | null = null;
  let finished = false;
  return {
    accepts(msg: { id?: unknown; params?: { name?: unknown; arguments?: unknown } }): boolean {
      const name = msg.params?.name;
      const a = (msg.params?.arguments ?? {}) as Args;
      if (["search", "recall", "context", "rules"].includes(String(name))) return true;
      if (name === "undo") return a.commit === undefined;
      if (name === "harvest" && a.action === "start" && starting === undefined && harvest === null) {
        starting = msg.id;
        return true;
      }
      if (finished || harvest === null || a.harvest !== harvest) return false;
      if (name === "harvest" && a.action === "finish") { finished = true; return true; }
      if (name === "save") return !list(a.notes).some((n) => n.remove === true);
      if (name === "documents") return ["add", "find", "open", "sent"].includes(String(a.action));
      return false;
    },
    answered(msg: { id?: unknown; result?: { content?: { text?: string }[] } } | null) {
      if (starting === undefined || msg?.id !== starting) return;
      starting = undefined;
      try {
        const r = JSON.parse(String(msg?.result?.content?.[0]?.text));
        if (r.status === "started" && typeof r.harvest === "string") harvest = r.harvest;
      } catch { /* No branch was identified, so no write is allowed. */ }
    },
  };
}

/**
 * Serves a worker's or a chat's engine on stdin and stdout as Core's server `command` does, which it starts and stops
 * with it. Each line goes on whole and in order, but a call that needs a yes, which waits for its press while others go on.
 */
export async function gateCore(ctx: GateContext & { clock?: Clock }, command: string[]): Promise<number> {
  const clock = ctx.clock ?? systemClock;
  const harvest = ctx.harvest ? harvestCalls() : null;
  const core = Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: process.env });
  const out = relay;
  const reply: Reply = (msg) => out(JSON.stringify(msg));
  let closed = false;
  const toCore = (text: string) => { if (closed) return; core.stdin.write(text + "\n"); core.stdin.flush(); };
  // The gate's own lookups, which end as the engine is done with its tools; and the proposals Core named to the engine.
  const ended = new AbortController();
  const asked = lookups(toCore, clock, ended.signal);
  void core.exited.then(() => ended.abort());
  const proposals = new Map<string, Line | null>();
  const words: CoreWords = {
    title: async (note) => titleIn(await asked.call("tools/call", { name: "search", arguments: { open: note } })),
    proposal: (p) => proposals.get(p) ?? null,
  };
  const fromCore = (text: string) => {
    let msg: { id?: unknown } | null = null;
    try { msg = JSON.parse(text); } catch { /* passed on as Core said it */ }
    if (asked.answered(msg)) return;
    harvest?.answered(msg);
    for (const p of proposalsIn(msg)) proposals.set(p.id, p.shows);
    out(text);
  };
  const back = (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of core.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n")) >= 0) { fromCore(buffer.slice(0, cut)); buffer = buffer.slice(cut + 1); }
    }
    if (buffer) fromCore(buffer);
    ended.abort();
  })();
  let sql: SQL | null = null;
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n")) >= 0) {
      const text = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 1);
      let msg: { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown } } | null = null;
      try { msg = JSON.parse(text); } catch { /* Core answers what it cannot read */ }
      if (harvest && msg?.method === "tools/call") {
        if (harvest.accepts(msg)) toCore(text);
        else reply({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: line("harvestWriteRefused") }], isError: true } });
        continue;
      }
      // A chat harvests through the Hub's own harvest, with its lines, Board error and stops, never Core's tool directly (HV02).
      if (ctx.chat !== undefined && msg?.method === "tools/call" && msg.params?.name === "harvest") {
        reply({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: line("mcpHarvestHubTool") }], isError: true } });
        continue;
      }
      const y = msg?.method === "tools/call" && msg.params && typeof msg.params.arguments === "object" && msg.params.arguments
        ? yesIn(msg.params.name, msg.params.arguments as Args) : null;
      if (!y) { toCore(text); continue; }
      sql ??= connect(ctx.home, machineLogin(thisMachine(ctx.home)), undefined, 1);
      const id = msg!.id;
      void askFirst({ ...ctx, clock }, sql, id, y, words, () => toCore(text), reply)
        .catch(() => reply({ jsonrpc: "2.0", id, error: { code: -32603, message: line("mcpAskFailed") } }));
    }
  }
  // The engine is done with its tools: a call still waiting for its press is answered by nobody, and Core ends.
  closed = true;
  ended.abort();
  core.stdin.end();
  const code = await core.exited;
  await back;
  await sql?.close().catch(() => {});
  return code;
}

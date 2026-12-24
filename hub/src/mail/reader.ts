import type { SQL } from "bun";
import { rmSync } from "node:fs";
import { asJob } from "../chat/jobs.ts";
import { eraseSession } from "../chat/lifecycle.ts";
import type { ChatRow } from "../chat/posts.ts";
import { runTurn, type TurnDeps } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { findPreset, presetFor, presetId } from "../engines/presets.ts";
import { vaultPath } from "../home.ts";
import { gated, waitCause, withLogin, type Admitted } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import type { MailDeps, MailRow } from "./boxes.ts";
import { marked, markedMail, type Content } from "./content.ts";
import type { Facts } from "./facts.ts";
import { cut, cutLinks, tidy } from "./parse.ts";
import type { Asks, Kind } from "./rules.ts";
import type { Matter } from "./takes.ts";

// The reader (ML13 to ML16): one run of a model that gets one mail, marked as data, with what code knows of it, and
// answers in a fixed form. It has no tools, so whatever a mail says, the most it can do is this one answer, whose chat and
// open mail code holds to the lists it was given. A second reader looks again at what would leave silently (ML57).

type Way = "app-password" | "sign-in" | "other";
type KeyKind = "code" | "pin" | "link" | "licence" | "other";
export interface Answer {
  /** What happens if the person does nothing, and by when. */
  asks: Asks; by: string | null;
  /** Whose matter it is, by its chat if it has one and by its row if it has that, the open mail it continues and what it does to that one. */
  chat: number | null; matter: number | null; joins: number | null; effect: "adds" | "replaces" | "closes" | null;
  kind: Kind;
  /** The kind of key it carries; the key itself is never kept. */
  key: KeyKind | null;
  /** What it reports as a new way into an account, and whether that account opens others. */
  way: Way | null; root: boolean;
  /** Its content is in a portal or an app; it speaks to an assistant; its point is that bank details changed. */
  elsewhere: boolean; orders: boolean; bank: boolean;
  /** Who is to be paid, as the mail calls them. */
  payee: string | null;
  sure: "yes" | "matter" | "mail";
  /** Its host found the sender false and the reader calls it junk. */
  fake?: boolean;
  say: string;
  /** Bank accounts that differ from the payee's earlier ones, until its person has dealt with them. */
  ibans?: string[];
}

export interface Open { id: number; line: string; arrived: string; by: string | null; matter: string | null }
/** All a reader is told beside the mail. */
export interface Context {
  person: string; today: string; own: string[]; matters: Matter[];
  open: Open[]; thread: string[]; wishes: string[]; cases: string[]; facts: Facts;
}

export interface ReadDeps extends MailDeps { turn: TurnDeps; signal?: AbortSignal; /** The program that reads the words in a picture, if this machine has it. */ sees?: string | null }

async function setupOf(d: ReadDeps, person: number, picked: string | null, or: boolean): Promise<Admitted | null> {
  const a = readSettings(d.home.settings).agents;
  const preset = (picked ? findPreset(a, picked) : undefined) ?? (or ? presetFor(a, String(person))?.preset : undefined);
  if (!preset) return null;
  const setup = { id: presetId(preset), base: preset, preset, model: preset.model };
  return withLogin(a, setup, setup, String(person));
}
/** The setups that read a person's mail: the one they picked, else their own default, and their second reader if they have one. */
export async function readersOf(d: ReadDeps, person: number): Promise<{ first: Admitted | null; second: Admitted | null }> {
  const [mine] = await d.sql`select preset, second from mail_people where person = ${person}` as { preset: string | null; second: string | null }[];
  return { first: await setupOf(d, person, mine?.preset ?? null, true), second: mine?.second ? await setupOf(d, person, mine.second, false) : null };
}

/** The chat that lists a person's mail, while it can take posts (ML05 ML46). */
export async function mailChat(sql: SQL, person: number): Promise<ChatRow | null> {
  return (await sql`select c.* from mail_people p join chats c on c.id = p.chat where p.person = ${person} and c.person = p.person and c.state = 'open' and c.gone_at is null` as ChatRow[])[0] ?? null;
}

type Shown = Pick<MailRow, "sender_name" | "sender" | "subject" | "arrived_at" | "proof">;
/** Code's own findings, each a line the mail cannot write itself. */
function factLines(m: Shown, f: Facts): string[] {
  return [
    line(m.proof === "proven" ? "mailFactProven" : m.proof === "failed" ? "mailFactFailed" : "mailFactUnknown"),
    ...(f.self ? [line("mailFactSelf")] : []), ...(f.first ? [line("mailFactFirst")] : []), ...(f.like ? [line("mailFactLike", { domain: f.like })] : []),
    ...(f.replies ? [line("mailFactReplies", { domain: f.replies })] : []), ...(f.links.length ? [line("mailFactLinks", { hosts: f.links.join(", ") })] : []),
    ...(f.to ? [line("mailFactTo", { address: f.to })] : []), ...(f.given ? [line("mailFactGiven", { domain: f.given })] : []),
    ...(f.runs.length ? [line("mailFactRuns", { names: f.runs.join(", ") })] : []), ...(f.unread.length ? [line("mailFactUnread", { names: f.unread.join(", ") })] : []),
  ].map((l) => marked(tidy(l)));
}
const list = (title: string, all: string[]): string[] => all.length ? ["", title, ...all.map(marked)] : [];

/** What the reader is handed: its task and form, the lists, what is known, and the mail marked as data. */
export function promptOf(x: Context, m: Shown, c: Content): string {
  const matters = x.matters.map((c, i) => [line(c.about ? "mailReaderMatter" : "mailReaderMatterBare", { number: i + 1, matter: c.name, about: c.about }), ...(c.takes ? [line("mailTakes", { takes: c.takes })] : [])].join(" "));
  return [
    line("mailReaderTask", { person: x.person, today: x.today, addresses: x.own.join(", ") }), "", line("mailReaderAsks"), "", line("mailReaderKinds"), "", line("mailReaderMarks"), "", line("mailReaderSay"), "", line("mailReaderForm"),
    "", line("mailReaderMatters"), ...(matters.length ? matters.map(marked) : [line("mailReaderNone")]),
    ...list(line("mailReaderOpen"), x.open.map((o, i) => line("mailReaderOpenOne", { number: i + 1, date: o.arrived, line: o.line, by: o.by ?? line("mailReaderNone"), matter: o.matter ?? line("mailReaderNone") }))),
    ...list(line("mailReaderThreads"), x.thread), ...list(line("mailReaderWishes"), x.wishes), ...list(line("mailReaderCases"), x.cases),
    "", line("mailReaderFacts"), ...factLines(m, x.facts), "", line("mailReaderMail"), markedMail(m, c), "", line("mailReaderEnd"),
  ].join("\n");
}

/** The second reader's question about a mail that would leave with no sound. It gets no wish and no case, so nothing a person said once can quieten it. */
export const doubtPrompt = (x: Pick<Context, "person" | "today" | "facts">, m: Shown, c: Content): string =>
  [line("mailSecondTask", { person: x.person, today: x.today }), "", line("mailSecondForm"), "", line("mailReaderFacts"), ...factLines(m, x.facts), "", line("mailReaderMail"), markedMail(m, c), "", line("mailReaderEnd")].join("\n");

/** The one JSON object an answer holds, or null. */
function jsonIn(answer: string): Record<string, unknown> | null {
  try { return JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)) as Record<string, unknown>; } catch { return null; }
}
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | undefined => all.find((a) => a === v);

/** What a line may hold of the reader's words: on one line, with no link and none of the mail's keys (ML19 ML56). */
function sayable(said: string, keys: string[], keyOut: (s: string, keys: string[]) => string): string {
  return cut(keyOut(cutLinks(tidy(said)).replace(/\(link to ([^)]*)\)/g, "$1"), keys).replace(/[*`~|<>[\]\\]/g, "").replace(/(?<=[\p{L}\p{N}])\.(?=\p{L}{2,})/gu, ".⁠"), 300).trim();
}

/** The reader's answer, held to its form and its lists, with the keys it named; null when it is no answer (ML16). */
export function answerIn(said: string, x: Pick<Context, "matters" | "open">, keyOut: (s: string, keys: string[]) => string): { answer: Answer; keys: string[] } | null {
  const v = jsonIn(said);
  if (!v) return null;
  const pick = <T>(all: T[], n: unknown): T | null | undefined => n === null ? null : Number.isInteger(n) ? all[(n as number) - 1] : undefined;
  const asks = oneOf(v.asks, ["nothing", "know", "hold", "act"]), kind = oneOf(v.kind, ["letter", "receipt", "reading", "advert", "junk", "notice"]), sure = oneOf(v.sure, ["yes", "matter", "mail"]);
  const by = v.by === null || v.by === "now" ? v.by as string | null : typeof v.by === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.by) && !isNaN(Date.parse(v.by)) ? v.by : undefined;
  const matter = pick(x.matters, v.matter), joins = pick(x.open, v.joins);
  const effect = v.effect === null ? null : oneOf(v.effect, ["adds", "replaces", "closes"]);
  const way = v.way === null ? null : oneOf(v.way, ["app-password", "sign-in", "other"]);
  const key = v.key === null ? null : oneOf(v.key, ["code", "pin", "link", "licence", "other"]);
  const keys = Array.isArray(v.keys) && v.keys.every((k) => typeof k === "string") ? (v.keys as string[]).map((k) => tidy(k)).filter((k) => k.replace(/[\s-]/g, "").length >= 3).slice(0, 20) : undefined;
  if (!asks || !kind || !sure || by === undefined || matter === undefined || joins === undefined || effect === undefined || way === undefined || key === undefined || !keys) return null;
  // A key the reader did not name could not be taken out of anything.
  if (key !== null && key !== "link" && key !== "other" && !keys.length) return null;
  if ((joins === null) !== (effect === null) || [v.root, v.elsewhere, v.orders, v.bank].some((b) => typeof b !== "boolean") || typeof v.say !== "string") return null;
  const say = sayable(v.say, keys, keyOut);
  if (!say || (v.payee !== null && typeof v.payee !== "string")) return null;
  return { keys, answer: { asks, by, chat: matter?.chat ?? null, matter: matter?.id ?? null, joins: joins?.id ?? null, effect, kind, key, way, root: v.root as boolean, elsewhere: v.elsewhere as boolean, orders: v.orders as boolean, bank: v.bank as boolean, payee: v.payee === null ? null : cut(tidy(v.payee as string), 80) || null, sure, say } };
}
export interface Doubt { loses: boolean; way: Way | null }
export function doubtIn(said: string): Doubt | null {
  const v = jsonIn(said);
  const way = v?.way === null ? null : oneOf(v?.way, ["app-password", "sign-in", "other"]);
  return v && typeof v.loses === "boolean" && way !== undefined ? { loses: v.loses, way } : null;
}

/** What keeps a reading from its answer: its reader may not run now, or this very prompt made its run fail. */
type Kept = { waits: Said | null } | { failed: string };
export type Read<T> = { is: T } | { none: true } | Kept;

/**
 * Asks a reader: a run with no tool of any kind, as a job of the Mail chat, through the gate every engine run passes. An
 * answer `is` does not take is asked for once more (ML16). `waits` when the plan's background threshold, the login, the
 * key or the provider holds it now, with that as the reason (ML47), or the machine has no room, with none. `failed` when
 * the run itself broke off with nothing holding it.
 */
export async function asked<T>(d: ReadDeps, chat: ChatRow, setup: Admitted, prompt: string, is: (answer: string) => T | null): Promise<Read<T>> {
  for (let i = 0; i < 2; i++) {
    const answer = await ask(d, chat, setup, prompt);
    if (typeof answer !== "string") return answer;
    const got = is(answer);
    if (got !== null) return { is: got };
  }
  return { none: true };
}

/** One tool-less run and its answer, whose own record of the talk goes as it ends, since it holds the mail (ML18). */
async function ask(d: ReadDeps, chat: ChatRow, setup: Admitted, prompt: string): Promise<string | Kept> {
  const stop = new AbortController();
  const end = () => stop.abort();
  d.signal?.addEventListener("abort", end, { once: true });
  const { preset } = setup;
  let folder: string | null = null;
  try {
    const ran = await gated({ sql: d.sql, clock: d.clock, machine: d.machine, home: d.home }, setup, "mail", async (pass) => {
      const job = await asJob(d.sql, { chat: chat.id, kind: "mail", label: line("jobMail"), machine: d.machine, at: d.clock.now(), engine: preset.engine, login: setup.login ?? null }, stop, async (_c, id) => {
        if (!(await pass())) return undefined;
        return await runTurn(d.turn, { preset, model: setup.model, prompt, person: String(chat.person), vault: vaultPath(d.home, Number(chat.person)), session: null, readOnly: true, readsFor: chat.id, job: id, signal: stop.signal, ...(setup.login ? { login: setup.login } : {}) }, DRIVERS[preset.engine], undefined, (f) => { folder = f; });
      }, () => d.clock.now());
      return job?.done;
    }, (r) => r);
    const r = ran?.done;
    if (r?.session) await eraseSession(d.home, preset.engine, r.session, { programs: d.turn.programs, clock: d.clock });
    if (r?.ended === "answered") return r.text;
    const waits = await waitCause(d.sql, readSettings(d.home.settings), chat, d.clock.now(), "mail", setup);
    // It ran and ended with no answer, and nothing holds its engine: that is about this one prompt.
    return !waits && r && ["failed", "timeout", "closed"].includes(r.ended) ? { failed: r.reason ?? r.ended } : { waits };
  } finally {
    d.signal?.removeEventListener("abort", end);
    if (folder) rmSync(folder, { recursive: true, force: true });
  }
}

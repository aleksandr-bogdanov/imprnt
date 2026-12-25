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
import { cut, cutLinks, tidy, unlinked } from "./parse.ts";
import type { Asks, Kind, Needs } from "./rules.ts";
import type { Matter } from "./takes.ts";

// The reader (ML13 to ML16): one run of a model that gets one mail, marked as data, with what code knows of it, and
// answers in a fixed form. It has no tools, so whatever a mail says, the most it can do is this one answer, whose chat and
// open mail code holds to the lists it was given.

type Way = "app-password" | "sign-in" | "other";
type KeyKind = "code" | "pin" | "link" | "licence" | "other";
export interface Answer {
  /** What happens if the person does nothing, and by when. */
  asks: Asks; by: string | null;
  /** The step it wants, when it asks for one, and that in words; an answer without the words is one all the same. */
  needs: Needs | null; step?: string | null;
  /** Whose matter it is, by its chat if it has one and by its row if it has that, the open mail it continues and what it does to that one. */
  chat: number | null; matter: number | null; joins: number | null; effect: "adds" | "replaces" | "closes" | null;
  kind: Kind;
  /** The kind of key it carries; the key itself is never kept. */
  key: KeyKind | null;
  /** What it reports as a new way into an account, and whether that account opens others. */
  way: Way | null; root: boolean;
  /** It speaks to an assistant; its point is that bank details changed. */
  orders: boolean; bank: boolean;
  sure: "yes" | "matter" | "mail";
  /** What it says in a few words, for a list of many mails; an answer without it is one all the same. */
  gist?: string | null;
  /** Its host found the sender false and the reader calls it junk. */
  fake?: boolean;
  say: string;
}

export interface Open { id: number; line: string; arrived: string; by: string | null; matter: string | null }
/** All a reader is told beside the mail. */
export interface Context {
  person: string; today: string; own: string[]; matters: Matter[];
  open: Open[]; thread: string[]; wishes: string[]; cases: string[]; facts: Facts;
}

export interface ReadDeps extends MailDeps { turn: TurnDeps; signal?: AbortSignal; /** The program that reads the words in a picture, if this machine has it. */ sees?: string | null }

/** The setup that reads a person's mail: the one they picked, else their own default. */
export async function readerOf(d: ReadDeps, person: number): Promise<Admitted | null> {
  const [mine] = await d.sql`select preset from mail_people where person = ${person}` as { preset: string | null }[];
  const a = readSettings(d.home.settings).agents;
  const preset = (mine?.preset ? findPreset(a, mine.preset) : undefined) ?? presetFor(a, String(person))?.preset;
  if (!preset) return null;
  const setup = { id: presetId(preset), base: preset, preset, model: preset.model };
  return withLogin(a, setup, setup, String(person));
}

/** The chat that lists a person's mail, while it can take posts (ML05 ML46). */
export async function mailChat(sql: SQL, person: number): Promise<ChatRow | null> {
  return (await sql`select c.* from mail_people p join chats c on c.id = p.chat where p.person = ${person} and c.person = p.person and c.state = 'open' and c.gone_at is null` as ChatRow[])[0] ?? null;
}

type Shown = Pick<MailRow, "sender_name" | "sender" | "subject" | "arrived_at" | "proof">;
/** Code's own findings, each a line the mail cannot write itself. */
function factLines(m: Shown, f: Facts): string[] {
  return [
    ...(m.proof === "none" ? [] : [line(m.proof === "proven" ? "mailFactProven" : m.proof === "failed" ? "mailFactFailed" : "mailFactUnknown")]),
    ...(f.self ? [line("mailFactSelf")] : []), ...(f.first ? [line("mailFactFirst")] : []), ...(f.answered ? [line("mailFactAnswered")] : []), ...(f.old ? [line("mailFactOld")] : []),
    ...(f.replies ? [line("mailFactReplies", { domain: f.replies })] : []), ...(f.links.length ? [line("mailFactLinks", { hosts: f.links.join(", ") })] : []),
    ...(f.runs.length ? [line("mailFactRuns", { names: f.runs.join(", ") })] : []), ...(f.locked.length ? [line("mailFactLocked", { names: f.locked.join(", ") })] : []), ...(f.unread.length ? [line("mailFactUnread", { names: f.unread.join(", ") })] : []),
  ].map((l) => marked(tidy(l)));
}
const list = (title: string, all: string[]): string[] => all.length ? ["", title, ...all.map(marked)] : [];

/** One mail with all its reader is told beside it. */
export interface One { x: Context; m: Shown; c: Content }
/** What the reader is handed: its task and form, the lists, what is known, and the mail marked as data. Several mails of one person, told of the same matters and open mails, may be read in one run (ML68). */
export function promptOf(...mails: One[]): string {
  const [{ x }] = mails as [One], many = mails.length > 1;
  const matters = x.matters.map((c, i) => [line(c.about ? "mailReaderMatter" : "mailReaderMatterBare", { number: i + 1, matter: c.name, about: c.about }), ...(c.takes ? [line("mailTakes", { takes: c.takes })] : [])].join(" "));
  return [
    line("mailReaderTask", { person: x.person, today: x.today, addresses: x.own.join(", ") }), "", line("mailReaderAsks"), "", line("mailReaderKinds"), "", line("mailReaderMarks"), "", line("mailReaderSay"), "", line("mailReaderStep"), "", line("mailReaderGist"), "", line(many ? "mailReaderFormMany" : "mailReaderForm", { form: line("mailReaderFields") }),
    "", line("mailReaderMatters"), ...(matters.length ? matters.map(marked) : [line("mailReaderNone")]),
    ...list(line("mailReaderOpen"), x.open.map((o, i) => line("mailReaderOpenOne", { number: i + 1, date: o.arrived, line: o.line, by: o.by ?? line("mailReaderNone"), matter: o.matter ?? line("mailReaderNone") }))),
    ...list(line("mailReaderWishes"), x.wishes),
    ...mails.flatMap(({ x, m, c }, i) => [...(many ? ["", line("mailReaderNumber", { number: i + 1 })] : []), ...list(line("mailReaderThreads"), x.thread), ...list(line("mailReaderCases"), x.cases), "", line("mailReaderFacts"), ...factLines(m, x.facts), "", line("mailReaderMail"), markedMail(m, c)]),
    "", line("mailReaderEnd"),
  ].join("\n");
}

/** The one JSON object an answer holds, or null. */
function jsonIn(answer: string): Record<string, unknown> | null {
  try { return JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)) as Record<string, unknown>; } catch { return null; }
}
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | undefined => all.find((a) => a === v);

/** What a line may hold of the reader's words: on one line, with no link and none of the mail's keys (ML19 ML56). */
function sayable(said: string, keys: string[], keyOut: (s: string, keys: string[]) => string): string {
  return cut(unlinked(keyOut(cutLinks(tidy(said)).replace(/\(link to ([^)]*)\)/g, "$1"), keys).replace(/[*`~|<>[\]\\]/g, "")), 300).trim();
}

/** The reader's answer, held to its form and its lists, with the keys it named; else the fields that make it no answer (ML16). */
export function answerIn(said: string, x: Pick<Context, "matters" | "open">, keyOut: (s: string, keys: string[]) => string): Took<{ answer: Answer; keys: string[] }> {
  const v = jsonIn(said);
  if (!v) return { wrong: ["JSON"] };
  const pick = <T>(all: T[], n: unknown): T | null | undefined => n === null ? null : Number.isInteger(n) ? all[(n as number) - 1] : undefined;
  const asks = oneOf(v.asks, ["nothing", "know", "hold", "act"]), kind = oneOf(v.kind, ["letter", "receipt", "reading", "advert", "junk", "notice"]), sure = oneOf(v.sure, ["yes", "matter", "mail"]);
  const needs = asks === "act" ? oneOf(v.needs, ["reply", "pay", "send", "decide", "check"]) : null;
  const by = v.by === null || v.by === "now" ? v.by as string | null : typeof v.by === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.by) && !isNaN(Date.parse(v.by)) ? v.by : undefined;
  const matter = pick(x.matters, v.matter), joins = pick(x.open, v.joins);
  // What a mail does to an open one means nothing when it names none.
  const effect = joins === null ? null : oneOf(v.effect, ["adds", "replaces", "closes"]);
  const way = v.way === null ? null : oneOf(v.way, ["app-password", "sign-in", "other"]);
  const key = v.key === null ? null : oneOf(v.key, ["code", "pin", "link", "licence", "other"]);
  const keys = Array.isArray(v.keys) && v.keys.every((k) => typeof k === "string") ? (v.keys as string[]).map((k) => tidy(k)).filter((k) => k.replace(/[\s-]/g, "").length >= 3).slice(0, 20) : undefined;
  const say = typeof v.say === "string" && keys ? sayable(v.say, keys, keyOut) : "";
  // A key the reader did not name could not be taken out of anything.
  const unnamed = key && key !== "link" && key !== "other" && !keys?.length;
  if (!asks || needs === undefined || !kind || !sure || by === undefined || matter === undefined || joins === undefined || effect === undefined || way === undefined || key === undefined || !keys || unnamed || !say || [v.root, v.orders, v.bank].some((b) => typeof b !== "boolean")) {
    const bad = { asks: !asks, needs: needs === undefined, by: by === undefined, kind: !kind, matter: matter === undefined, joins: joins === undefined, effect: joins !== undefined && effect === undefined, key: key === undefined, keys: !keys || unnamed, way: way === undefined, root: typeof v.root !== "boolean", orders: typeof v.orders !== "boolean", bank: typeof v.bank !== "boolean", sure: !sure, say: !say && !!keys };
    return { wrong: Object.entries(bad).filter(([, b]) => b).map(([field]) => field) };
  }
  return { keys, answer: { asks, by, needs, chat: matter?.chat ?? null, matter: matter?.id ?? null, joins: joins?.id ?? null, effect, kind, key, way, gist: typeof v.gist === "string" ? sayable(v.gist, keys, keyOut).slice(0, 100).replace(/[.\s]+$/, "") || null : null, step: needs && typeof v.step === "string" ? sayable(v.step, keys, keyOut).slice(0, 120).replace(/[.\s]+$/, "") || null : null, root: v.root as boolean, orders: v.orders as boolean, bank: v.bank as boolean, sure, say } };
}
/**
 * The answers about several mails, each under its number, with null for one that has none in the form. A mail that gives
 * orders may have spoken about the others too, so then only it has its answer; and no key of one stays in another's words.
 */
export function answersIn(said: string, all: One[], keyOut: (s: string, keys: string[]) => string): Took<({ answer: Answer; keys: string[] } | null)[]> {
  let v: unknown;
  try { v = JSON.parse(said.slice(said.indexOf("["), said.lastIndexOf("]") + 1)); } catch { return { wrong: ["JSON"] }; }
  if (!Array.isArray(v)) return { wrong: ["JSON"] };
  const got = all.map(({ x }, i) => { const o = (v as unknown[]).filter((a) => (a as { mail?: unknown } | null)?.mail === i + 1), a = o.length === 1 ? answerIn(JSON.stringify(o[0]), x, keyOut) : { wrong: ["mail"] }; return "wrong" in a ? null : a; });
  const orders = got.some((g) => g?.answer.orders), keys = got.flatMap((g) => g?.keys ?? []);
  return got.map((g) => !g || (orders && !g.answer.orders) ? null : { ...g, answer: { ...g.answer, say: keyOut(g.answer.say, keys), step: g.answer.step && keyOut(g.answer.step, keys), gist: g.answer.gist && keyOut(g.answer.gist, keys) } });
}
/** What keeps a reading from its answer: its reader may not run now, or this very prompt made its run fail. */
type Kept = { waits: Said | null } | { failed: string };
/** What an answer gave, or the fields of the form it got wrong. */
export type Took<T> = T | { wrong: string[] };
export type Read<T> = { is: T } | { none: string[] } | Kept;

/**
 * Asks a reader: a run with no tool of any kind, as a job of the Mail chat, through the gate every engine run passes. An
 * answer `is` does not take is asked for once more, with what was wrong with it (ML16). `waits` when the plan's background threshold, the login, the
 * key or the provider holds it now, with that as the reason (ML47), or the machine has no room, with none. `failed` when
 * the run itself broke off with nothing holding it.
 */
export async function asked<T>(d: ReadDeps, chat: ChatRow, setup: Admitted, prompt: string, is: (answer: string) => Took<T>): Promise<Read<T>> {
  let wrong: string[] = [];
  for (let i = 0; i < 2; i++) {
    const answer = await ask(d, chat, setup, wrong.length ? `${prompt}\n\n${line("mailReaderAgain", { fields: wrong.join(", ") })}` : prompt);
    if (typeof answer !== "string") return answer;
    const got = is(answer);
    if (!(got !== null && typeof got === "object" && "wrong" in got)) return { is: got as T };
    wrong = got.wrong;
  }
  return { none: wrong };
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

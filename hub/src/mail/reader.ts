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
import type { MailDeps, Mailbox, MailRow } from "./boxes.ts";
import { entryWords, foldersOf, mapOf, matterChats, mayHold } from "./map.ts";
import { marked, markedMail, type Content } from "./content.ts";
import { cut, tidy } from "./parse.ts";

// The reader (ML13 to ML16): one run of a model that gets one mail, marked as data, and answers in a fixed form. It has
// no tools, so whatever a mail says, the most it can do is this one answer, whose chat and folder code holds to the
// lists it was given.

export type Need = "no" | "yes" | "soon";
export interface Verdict {
  who: string; want: string; deadline: string | null; recommendation: string;
  /** The chat that handles the matter, null for none. */
  chat: number | null;
  /** The folder it belongs in, null when none of the mailbox's fits. */
  folder: string | null;
  need: Need; spam: boolean;
  /** What the reader is not sure of; its chat and folder are then only its best guess. */
  unsure: "no" | "chat" | "folder" | "both";
}

export interface Choice { chats: { id: number; name: string; about: string; takes: string }[]; folders: { path: string; name: string; says: string }[] }

export interface ReadDeps extends MailDeps { turn: TurnDeps; signal?: AbortSignal }

/** The setup that reads a person's mail: the one they picked, else their own default. */
export async function readerOf(d: ReadDeps, person: number): Promise<Admitted | null> {
  const a = readSettings(d.home.settings).agents;
  const picked = (await d.sql`select preset from mail_people where person = ${person}` as { preset: string | null }[])[0]?.preset;
  const preset = (picked ? findPreset(a, picked) : undefined) ?? presetFor(a, String(person))?.preset;
  if (!preset) return null;
  const setup = { id: presetId(preset), base: preset, preset, model: preset.model };
  return withLogin(a, setup, setup, String(person));
}

/** The chat that lists a person's mail, while it can take posts (ML05 ML46). */
export async function mailChat(sql: SQL, person: number): Promise<ChatRow | null> {
  return (await sql`select c.* from mail_people p join chats c on c.id = p.chat where p.person = ${person} and c.person = p.person and c.state = 'open' and c.gone_at is null` as ChatRow[])[0] ?? null;
}

/**
 * What a mail may be given to: the person's open chats but General, the Mail chat and those closed to reports, each with
 * what it was made for and what the person's map says it takes; and the mailbox's folders with the map's own.
 */
export async function choices(sql: SQL, box: Mailbox): Promise<Choice> {
  const map = await mapOf(sql, box.person);
  const all = await matterChats(sql, box.person);
  const chats = all.filter((c) => !map.some((e) => e.closed && e.chat === c.id));
  const nameOf = (id: number | null) => all.find((c) => c.id === id)?.name ?? null;
  return {
    chats: chats.map((c) => ({ ...c, takes: map.filter((e) => e.chat === c.id && e.takes).map((e) => e.takes).join(" ") })),
    folders: (await foldersOf(sql, box)).filter((f) => mayHold(f.role)).map((f) => ({ path: f.path, name: f.name, says: entryWords(f.entry, nameOf(f.entry?.chat ?? null)).join(" ") })),
  };
}

/** Where earlier mails of a mail's thread went, the newest first: by the mails it says it answers, or that answer it (ML14). */
export async function threadOf(sql: SQL, m: MailRow): Promise<{ chat: number | null; folder: string | null }[]> {
  return (await sql`select chat, folder from mails where mailbox = ${m.mailbox} and id <> ${m.id} and verdict is not null
                      and (message_id = any(${sql.array(m.refs, "text")}) or refs && ${sql.array([...m.refs, ...(m.message_id ? [m.message_id] : [])], "text")})
                    order by arrived_at desc, id desc limit 5` as { chat: number | null; folder: string | null }[]).map((r) => ({ chat: r.chat === null ? null : Number(r.chat), folder: r.folder }));
}

/** What the reader is handed: the form, the lists, what is known of this sender or thread, and the mail marked as data. */
export async function promptOf(sql: SQL, box: Mailbox, m: MailRow, c: Content, choice: Choice, today: string): Promise<string> {
  const person = (await sql`select name from people where id = ${box.person}` as { name: string }[])[0]!.name;
  const chats = choice.chats.map((x, i) => [line(x.about ? "mailReaderChat" : "mailReaderChatBare", { number: i + 1, chat: x.name, about: x.about }), ...(x.takes ? [line("mailMapTakes", { takes: x.takes })] : [])].join(" "));
  const folders = choice.folders.map((x, i) => [line("mailReaderFolder", { number: i + 1, folder: x.name }), ...(x.says ? [x.says] : [])].join(" "));
  const thread = (await threadOf(sql, m)).map((t) => line("mailReaderThread", { chat: choice.chats.find((x) => x.id === t.chat)?.name ?? line("mailReaderNone"), folder: choice.folders.find((f) => f.path === t.folder)?.name ?? line("mailReaderNone") }));
  const said = (await sql`select about, says from mail_memory where person = ${box.person} order by at desc limit 100` as { about: string; says: string }[]).map((x) => marked(line("mailReaderSaid", { about: x.about, says: x.says })));
  return [
    line("mailReaderTask", { person, today }), "", line("mailReaderForm"), "",
    line("mailReaderChats"), ...(chats.length ? chats.map(marked) : [line("mailReaderNone")]), "",
    line("mailReaderFolders"), ...(folders.length ? folders.map(marked) : [line("mailReaderNone")]),
    ...(thread.length ? ["", line("mailReaderThreads"), ...thread] : []), ...(said.length ? ["", line("mailReaderMemory"), ...said] : []),
    "", line("mailReaderMail"), markedMail(m, c), "", line("mailReaderEnd"),
  ].join("\n");
}

const LONGEST = { who: 120, want: 400, recommendation: 500 };

/** The one JSON object an answer holds, or null. */
function jsonIn(answer: string): Record<string, unknown> | null {
  try { return JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)) as Record<string, unknown>; } catch { return null; }
}

/** The reader's answer, held to its form and its lists; null when it is no verdict (ML16). */
export function verdictOf(answer: string, choice: Choice): Verdict | null {
  const v = jsonIn(answer);
  if (!v) return null;
  const words = (k: keyof typeof LONGEST): string | null => typeof v[k] === "string" && tidy(v[k]) ? cut(tidy(v[k]), LONGEST[k]) : null;
  const [who, want, recommendation] = [words("who"), words("want"), words("recommendation")];
  const pick = <T>(list: T[], n: unknown): T | null | undefined => n === null ? null : Number.isInteger(n) ? list[(n as number) - 1] : undefined;
  const chat = pick(choice.chats, v.chat), folder = pick(choice.folders, v.folder);
  const deadline = v.deadline === null ? null : typeof v.deadline === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.deadline) && !isNaN(Date.parse(v.deadline)) ? v.deadline : undefined;
  if (!who || !want || !recommendation || chat === undefined || folder === undefined || deadline === undefined || typeof v.spam !== "boolean") return null;
  if (!["no", "yes", "soon"].includes(v.need as string) || !["no", "chat", "folder", "both"].includes(v.unsure as string)) return null;
  return { who, want, deadline, recommendation, chat: chat?.id ?? null, folder: folder?.path ?? null, need: v.need as Need, spam: v.spam, unsure: v.unsure as Verdict["unsure"] };
}

/** What keeps a reading from its answer: its reader may not run now, or this very prompt made its run fail. */
type Kept = { waits: Said | null } | { failed: string };
export type Reading = { verdict: Verdict } | { none: true } | Kept;

/**
 * Reads one mail: a run with no tool of any kind, as a job of the Mail chat, through the gate every engine run passes. An
 * answer that is no verdict is asked for once more (ML16). `waits` when the plan's background threshold, the login, the
 * key or the provider holds it now, with that as the reason (ML47), or the machine has no room, with none; the mail is
 * then as unread as before. `failed` when the run itself broke off with nothing holding it.
 */
export async function read(d: ReadDeps, chat: ChatRow, setup: Admitted, prompt: string, choice: Choice): Promise<Reading> {
  const got = await twice(d, chat, setup, prompt, (answer) => verdictOf(answer, choice));
  return "is" in got ? { verdict: got.is } : got;
}

type Read<T> = { is: T } | { none: true } | Kept;

async function twice<T>(d: ReadDeps, chat: ChatRow, setup: Admitted, prompt: string, is: (answer: string) => T | null): Promise<Read<T>> {
  for (let i = 0; i < 2; i++) {
    const answer = await ask(d, chat, setup, prompt);
    if (typeof answer !== "string") return answer;
    const got = is(answer);
    if (got !== null) return { is: got };
  }
  return { none: true };
}

/** A tool-less run whose answer is one JSON object that `is` takes; asked once more when it does not. */
export const answerOf = <T>(d: ReadDeps, chat: ChatRow, setup: Admitted, prompt: string, is: (v: Record<string, unknown>) => T | null): Promise<Read<T>> =>
  twice(d, chat, setup, prompt, (answer) => { const v = jsonIn(answer); return v && is(v); });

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

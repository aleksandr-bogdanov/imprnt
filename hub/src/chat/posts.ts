import type { SQL } from "bun";
import type { Clock } from "../clock.ts";
import type { Log } from "../log.ts";
import { readSettings, type HarvestMode, type Settings } from "../settings/settings.ts";
import { isGeneralLine, pluginLineTypes, pluginOfKind } from "../plugins/registry.ts";
import { line, type LineKey } from "../text/catalog.ts";
import { HUB_LINES, LIMITS, type ChatApp, type Platform, type Posted } from "./app.ts";
import { splitAnswer, splitForDiscord, type Part } from "./split.ts";
import { uploadOf } from "../voice/send.ts";

// The one way out (X14 MS18 to MS23): everything the Hub posts, an answer's parts and its own lines alike, is stored
// first as a row of `posts`, and only this file's code posts it, from the store, in order per chat. An engine's text
// reaches a platform only this way.

/** One overwrite an archive changed, as it was before: its allow and deny, or none, which a reopen removes (CH20). */
/** What an archive changed in one overwrite: the bits it added to and took from its allow and its deny, and whether it made it (CH20). */
export interface Undo { id: string; type: number; made: boolean; allowOn: string; allowOff: string; denyOn: string; denyOff: string }

export interface ChatRow {
  server?: string | null;
  id: number; person: number; platform: Platform; place: string; name: string; name_key: string; general: boolean; machine: string;
  session: string | null; session_login?: string | null; session_preset: string | null; cursor: string | null; last_message_at: Date | null; read_at: Date | null; added_at: Date;
  state: "making" | "open" | "archiving" | "archived" | "deleting"; gone_at: Date | null; gone_asked: boolean;
  preset: string | null; model: string | null; engine: string | null; effort: string | null; archived_overwrites: unknown; results_told: boolean; paused: boolean;
  compaction: string | null; size: number | string | null; suggested: boolean; compacted_at: Date | null; handover: string | null;
  history_moved_at: Date | null; changing: boolean; harvested_to: number | string | null; compacted_to: number | string | null;
  compact_failed_at: Date | null; compact_failed_on: string | null; archived_from: string | null; archived_in: string | null; chats_in: string | null; archive_undo: Undo[] | null; channel_name: string | null;
  fallback: string | null; fallback_said: string | null;
  /** Whether it follows its default preset rather than one a person picked for it (EN37). */
  preset_follows?: boolean | null;
  /** The Hub's tools as its conversation was told of them (EN38). */
  tools_known?: Record<string, string> | null;
  /** Its own Kept running switch, or null for the household default (SL01 SL03). */
  kept?: boolean | null;
  /** When it is harvested; its own harvest time limit in minutes; its last harvest's failure while no later one worked (HV05 HV15 HV22). */
  harvest_mode?: HarvestMode | null; harvest_limit?: number | null; harvest_failed?: HarvestFailure | null;
  /** The folder its conversation was made in, by its name in the work folder (SL07). */
}

/** When a chat is harvested: every night, only when it is about to lose its talk or a person asks, or never (HV05). */
export type { HarvestMode };

/** Why a harvest failed, as its chat and the Board say it, and whether the next harvest tries again or waits for Try again (HV22 HV36). */
export interface HarvestFailure { key: LineKey; slots?: Record<string, string>; again: boolean; at?: string }

/** Page 208's and EN32's lines, each told to a person in General (LG04 LG11 LG13 LG16 LG23 LG40 EN32). */
const LOGIN_TYPES: [LineKey, LineKey][] = [
  ["lineLoginBroken", "typeLoginBroken"], ["lineLoginMissing", "typeLoginMissing"], ["lineLoginLinkCode", "typeLoginLink"], ["lineLoginLinkPaste", "typeLoginPaste"],
  ["lineLoginWorks", "typeLoginWorks"], ["lineLoginFirst", "typeLoginFirst"], ["linePlanNotice", "typePlanNotice"], ["linePlanHold", "typePlanHold"],
  ["lineKeyRefused", "typeKeyRefused"], ["lineKeyWorks", "typeKeyWorks"],
  ["lineOutOfCredit", "typeOutOfCredit"], ["lineCreditBack", "typeCreditBack"], ["lineFallbackOn", "typeFallbackOn"], ["lineFallbackOff", "typeFallbackOff"],
];

/** Page 208's tool login lines, each told to a person in General (LG34 LG36). */
const TOOL_TYPES: [LineKey, LineKey][] = [["lineToolBroken", "typeToolBroken"], ["lineToolMissing", "typeToolMissing"], ["lineToolBack", "typeToolBack"]];

/** The lines General gets: only what needs the person and cannot wait (X40). Every other warning stays on the Board. */
export const GENERAL_LINES: ReadonlySet<LineKey> = new Set(["lineStranger", "lineOutage", "lineNotDelivered", "lineMaybeLanded", "lineSlotsKeptFull", "lineSyncFailing", "lineMessageHeldGone", "councilGeneral", "lineBackupNoGood", "lineBackupWorks", "lineSecretsGone", ...LOGIN_TYPES.map(([k]) => k), ...TOOL_TYPES.map(([k]) => k)]);

/** Every kind of line the Hub posts in a chat, with the words a person marks it important by on the Board (X26). */
export const lineTypes = (): (readonly [LineKey, LineKey])[] => [...LINE_TYPES, ...pluginLineTypes()];
/** Those a person's General gets: what cannot wait. */
export const urgentLines = (): string[] => lineTypes().map(([k]) => k).filter((k) => GENERAL_LINES.has(k) || isGeneralLine(k));
const LINE_TYPES: [LineKey, LineKey][] = [
  ["lineStranger", "typeStranger"], ["lineOutage", "typeOutage"], ["lineNotDelivered", "typeNotDelivered"], ["lineMaybeLanded", "typeMaybeLanded"],
  ["lineFileMissing", "typeFileMissing"], ["lineFileArrived", "typeFileArrived"], ["lineNoAnswer", "typeNoAnswer"], ["lineOtherModel", "typeOtherModel"],
  ["lineSlotsKeptFull", "typeSlotsKeptFull"], ...LOGIN_TYPES, ...TOOL_TYPES,
  ["lineSyncFailing", "typeSyncFailing"], ["lineSharedStale", "typeSharedStale"], ["lineSecretsGone", "typeSecretsGone"],
  ["lineBackupNoGood", "typeBackupNoGood"], ["lineBackupWorks", "typeBackupWorks"],
];

/** A line that matters gets a bold lead (MS23). */
const LEADS: Partial<Record<LineKey, LineKey>> = { lineStranger: "leadAlarm" };

type Tx = SQL;

/** Whether a post holds an agent's own words, which are Markdown. */
const agentWords = (kind: string): boolean => kind === "answer" || kind === "lineAgentMessage";

/** The answer's parts, stored with the answer itself in the caller's transaction: on disk before anything is posted (X14). Another chat's message shown before it is stored the same way, under its own kind (AM10). `own` marks the parts of the message's own answer, which the message already holds whole (X25). */
export async function storeAnswer(tx: Tx, chat: ChatRow, message: number | null, text: string, limit: number, at: Date, kind: "answer" | LineKey = "answer", own = false): Promise<number | null> {
  let last: number | null = null;
  // Only an agent's words are Markdown; a secret or a Hub line goes as it is.
  const split = chat.platform === "discord" && agentWords(kind) ? splitForDiscord : splitAnswer;
  for (const part of split(text, limit)) {
    const [row] = await tx`insert into posts (chat, message, kind, plugin, text, file, stored_at, next_try_at, own_answer) values (${chat.id}, ${message}, ${kind}, ${pluginOfKind(kind)}, ${part.text}, ${part.file ?? null}, ${at}, ${at}, ${own}) returning id`;
    last = Number(row.id);
  }
  return last;
}

/**
 * Whether the bot lacks a right where a chat is, as the check last found it: then the Hub neither reads, nor answers,
 * nor posts there until it is given (IH15). On Discord a right missing on the server holds the whole server, one
 * missing in a chat's own channel only that chat; on Telegram one group.
 */
export async function blocked(sql: SQL, platform: Platform, place?: string): Promise<boolean> {
  let server: string | null = null;
  if (platform === "discord" && place) {
    const [row] = await sql`select server from chats where platform = 'discord' and place = ${place}`;
    server = row?.server ?? null;
  }
  if (platform === "discord" && server) {
    // Named positively: the server as a whole, the bot's membership there, or this chat's own channel. A key left by a
    // channel no chat holds any more is no stop for the others.
    const keys = ["server", "membership", place ?? ""].map((p) => `%bot-rights:discord:${server}:${p}`);
    return (await sql`select 1 from warnings where kind = 'bot-rights' and (key like any(${sql.array(keys, "text")}) or key like '%bot-rights:discord:content')`).length > 0;
  }
  const where = platform === "telegram" ? `%bot-rights:telegram:${place ?? ""}` : "%bot-rights:discord:%";
  return (await sql`select 1 from warnings where kind = 'bot-rights' and (key like ${where} or (${platform} = 'discord' and key like '%bot-rights:discord:content'))`).length > 0;
}

/** One of the Hub's own lines longer than one post: in parts that each fit one, as an answer is split (MS18 X32). */
export function storeLong(tx: Tx, chat: ChatRow, key: LineKey, slots: Record<string, string | number>, at: Date): Promise<number | null> {
  return storeAnswer(tx, chat, null, line(key, slots), LIMITS[chat.platform].text, at, key);
}

/**
 * One of the Hub's own lines in a chat, formatted as its platform shows Hub lines (MS23), in parts that each fit one
 * post once formatted, as an answer is split (MS18): a line can carry text of any length, such as a handover.
 */
export async function storeLine(sql: Tx, app: ChatApp | undefined, chat: ChatRow, key: LineKey, slots: Record<string, string | number>, at: Date, message: number | null = null, silent = false): Promise<void> {
  const lead = LEADS[key];
  const format = app ? (t: string, l?: string) => app.hubLine(t, l) : HUB_LINES[chat.platform];
  for (const part of lineParts(line(key, slots), LIMITS[chat.platform].text, format, lead ? line(lead) : undefined)) {
    await sql`insert into posts (chat, message, kind, plugin, text, file, stored_at, next_try_at, silent) values (${chat.id}, ${message}, ${key}, ${pluginOfKind(key)}, ${part.text}, ${part.file ?? null}, ${at}, ${at}, ${silent})`;
  }
}

/**
 * A Hub line's words in posts of at most `limit` characters once formatted, the lead on the first only. Formatting adds
 * to each line, on Discord its subtext mark, so the words are split again with less room until every part fits.
 */
export function lineParts(words: string, limit: number, format: (text: string, lead?: string) => string, lead?: string): Part[] {
  for (let room = limit; ; ) {
    const parts = splitAnswer(words, room).map((p, i) => (p.file ? p : { text: format(p.text, i === 0 ? lead : undefined) }));
    const over = Math.max(0, ...parts.filter((p) => !p.file).map((p) => p.text.length - limit));
    if (!over) return parts;
    room -= over;
  }
}

/** A person's entry chat: their first General, where the Hub reaches them first. */
export async function entryChat(sql: Tx, person: number): Promise<ChatRow | null> {
  const rows = await sql`select * from chats where person = ${person} and general order by id limit 1` as ChatRow[];
  return rows[0] ?? null;
}

/** A line to a person's General. Only a line that cannot wait goes there (X40). */
export async function toGeneral(sql: Tx, apps: Partial<Record<Platform, ChatApp>>, person: number, key: LineKey, slots: Record<string, string | number>, at: Date): Promise<void> {
  if (!GENERAL_LINES.has(key) && !isGeneralLine(key)) throw new Error(`${key} can wait, so it stays on the Board`);
  const chat = await entryChat(sql, person);
  if (chat) await storeLine(sql, apps[chat.platform], chat, key, slots, at);
}

/** "a, b and c": a list in plain words, from the catalog. */
export function listed(items: string[]): string {
  if (items.length < 2) return items[0] ?? "";
  return line("listAnd", { list: items.slice(0, -1).join(", "), last: items.at(-1)! });
}

/** Whether a time falls in quiet hours written as "22:00-07:00", in the household's time zone (X26). */
/** How quiet hours are written, as a person is shown. */
export const QUIET_EXAMPLE = "22:00-07:00";
export const QUIET = /^([01]?\d|2[0-3]):([0-5]\d)-([01]?\d|2[0-3]):([0-5]\d)$/;

export function inQuiet(quiet: string | null, at: Date, zone: string): boolean {
  const m = quiet?.match(QUIET);
  if (!m) return false;
  const [h, mi] = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at).split(":").map(Number);
  const now = h! * 60 + mi!;
  const from = Number(m[1]) * 60 + Number(m[2]);
  const to = Number(m[3]) * 60 + Number(m[4]);
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

/** When a failed send is tried again: Retry start after the first failure, doubling up to Retry most, with no end (MS20). */
export const retryAt = (s: Settings, tries: number, at: Date): Date => new Date(at.getTime() + Math.min(s.retryStart * 1000 * 2 ** (tries - 1), s.retryMost * 60_000));

export interface SendDeps {
  clock: Clock;
  log: Log;
  settingsFile: string;
  /** Called after a new post of the bot has landed in a chat and is recorded. */
  posted?: (chat: number) => Promise<void>;
  /** Called when a post found its chat's topic gone. */
  placeGone?: (chat: number) => Promise<void>;
}

export type Sent = { ok: true; id: string; at: Date } | { ok: false; tries: number; next: Date; cause: string; unsure: boolean; gone?: boolean; deferred?: boolean; refused?: boolean; at: Date };

/**
 * The one way the Hub's words reach a platform, a new post or an edit of one of its messages (X14). The clock is read
 * after the request (MS04); `record` stores what came of it, a failure with its next try (MS20), and says "settled" when
 * an edit's message was deleted and nothing is left to post, or "refused" when it tries a post refused for its form no
 * more. Then it is logged as what it is (X29): a failure as one, a rate limit the platform answered with as a wait, a
 * settled edit or a refused post as that, and a wait the Hub planned not at all. A new
 * post renews typing in its chat, since a message from the bot clears it (PC01, Bot API: sendChatAction).
 */
export async function send(deps: SendDeps, chat: { id: number; name: string }, tries: number, go: () => Promise<Posted>, record: (r: Sent) => Promise<void | "settled" | "refused">, post = false): Promise<Sent> {
  const r = await go();
  const at = deps.clock.now();
  const sent: Sent = r.ok ? { ok: true, id: r.id, at }
    : { ok: false, tries: tries + (r.deferred ? 0 : 1), next: r.retryAt ?? retryAt(readSettings(deps.settingsFile).settings, tries + 1, at), cause: r.cause, unsure: r.unsure, ...(r.gone ? { gone: true } : {}), ...(r.deferred ? { deferred: true } : {}), ...(r.refused ? { refused: true } : {}), at };
  const kept = await record(sent);
  if (!r.ok && r.placeGone) await deps.placeGone?.(chat.id);
  if (sent.ok) { if (post) await deps.posted?.(chat.id); }
  else if (kept === "settled") deps.log.write("info", "logPostGone", { chat: chat.name });
  else if (kept === "refused") deps.log.write("warning", "logPostRefused", { chat: chat.name, reason: sent.cause });
  else if (!sent.deferred && !r.ok && r.retryAt) deps.log.write("info", "logPostWaits", { chat: chat.name, seconds: Math.ceil((sent.next.getTime() - at.getTime()) / 1000) });
  else if (!sent.deferred) deps.log.write("warning", "logPostFailed", { chat: chat.name, count: sent.tries, reason: sent.cause });
  return sent;
}

export interface PostDeps extends SendDeps { sql: SQL; apps: Partial<Record<Platform, ChatApp>> }

/** The chats with something stored that is not delivered yet. */
export async function chatsToPost(sql: SQL): Promise<number[]> {
  return (await sql`select distinct chat from posts where delivered_at is null and refused_at is null and kind != 'secretShown' order by chat` as { chat: number }[]).map((r) => r.chat);
}

/**
 * Posts what is stored in one chat, oldest first. A failed post is tried again after a wait that starts at Retry start
 * and doubles to Retry most, with no end (MS20), and nothing in its chat overtakes it (MS22). A post the platform refused
 * for its own form is refused the same way at every try, so it is kept undelivered, tried no more, holds up nothing
 * behind it, and a line in its chat takes its place (MS33). During its person's quiet hours only answers to that
 * person's own messages and the line types they marked important go; the rest wait, unchanged, for the end (X26). The
 * clock is read after each request: a post is delivered when the platform took it, and its next try waits from when it
 * failed (MS04 MS20).
 */
export async function postChat(deps: PostDeps, id: number): Promise<void> {
  const { sql, clock } = deps;
  const s = readSettings(deps.settingsFile).settings;
  const chat = (await sql`select c.*, p.quiet, p.important from chats c join people p on p.id = c.person where c.id = ${id}` as (ChatRow & { quiet: string | null; important: string[] })[])[0];
  const app = chat && deps.apps[chat.platform];
  // A chat not made yet, or whose channel is gone, has nowhere to post: its posts wait (CH34 CH37).
  if (!chat || !app || !chat.place || chat.gone_at || (await blocked(sql, chat.platform, chat.place))) return;
  const quiet = inQuiet(chat.quiet, clock.now(), s.timeZone);
  const queue = await sql`select p.*, m.person as sender, m.kind as message_kind from posts p left join messages m on m.id = p.message
                          where p.chat = ${chat.id} and p.delivered_at is null and p.refused_at is null and p.kind != 'secretShown' order by p.id` as any[];
  for (const p of queue) {
    const own = p.kind === "answer" && p.message_kind === "person" && p.sender === chat.person;
    if (quiet && !own && !chat.important.includes(p.kind)) continue;
    if (new Date(p.next_try_at) > clock.now()) break;
    const r = await send(deps, chat, Number(p.tries), async () => (p.upload ? app.postUpload(chat.place, await uploadOf(sql, Number(p.upload)), p.text) : p.file ? app.postFile(chat.place, p.file, p.text, app.hubLine(line("lineAsFile"))) : app.post(chat.place, p.text, { formatted: agentWords(p.kind), ...(p.silent ? { silent: true } : {}) })), async (r) => {
      if (!r.ok && r.deferred) { await sql`update posts set next_try_at = ${r.next} where id = ${p.id}`; return; }
      if (!r.ok && r.refused) {
        // The chat hears a message is missing, in a short line of the catalog's. That line refused too is only logged,
        // so no refusal stores another (MS33).
        await sql.begin(async (tx) => {
          await tx`update posts set tries = ${r.tries}, cause = ${r.cause}, unsure = ${p.unsure || r.unsure}, refused_at = ${r.at} where id = ${p.id}`;
          if (p.kind !== "linePostRefused") await storeLine(tx, app, chat, "linePostRefused", {}, r.at);
        });
        return "refused";
      }
      if (!r.ok) { await sql`update posts set tries = ${r.tries}, next_try_at = ${r.next}, cause = ${r.cause}, unsure = ${p.unsure || r.unsure} where id = ${p.id}`; return; }
      await sql.begin(async (tx) => {
        await tx`update posts set delivered_at = ${r.at}, platform_id = ${r.id} where id = ${p.id}`;
        if (p.message !== null) {
          await tx`update messages set delivered_at = ${r.at} where (id = ${p.message} or went_with = ${p.message}) and delivered_at is null and answered_at is not null
                   and not exists (select 1 from posts where message = ${p.message} and kind = 'answer' and delivered_at is null)`;
        }
      });
    }, true);
    if (!r.ok && !r.refused) break;
  }
  await tell(deps, s.triesBeforeTelling);
}

/**
 * After Tries before telling failed tries, the person gets one line in their entry chat (MS21). One cause is one line:
 * every chat of that person whose post fails for the same cause is named in it, none of them gets a line of its own,
 * and while that cause goes on, a chat it reaches later adds no second line (X35).
 */
async function tell(deps: PostDeps, after: number): Promise<void> {
  await deps.sql.begin(async (tx) => {
    const due = await tx`select distinct c.person, p.cause, p.unsure from posts p join chats c on c.id = p.chat
                         where p.delivered_at is null and p.refused_at is null and not p.told and p.tries >= ${after}` as { person: number; cause: string; unsure: boolean }[];
    for (const d of due) {
      const touched = await tx`select p.id, c.name from posts p join chats c on c.id = p.chat
                               where c.person = ${d.person} and p.cause = ${d.cause} and p.delivered_at is null and p.refused_at is null and not p.told and p.tries > 0
                               order by c.id, p.id` as { id: number; name: string }[];
      if (!touched.length) continue;
      const told = await tx`select 1 from posts p join chats c on c.id = p.chat
                            where c.person = ${d.person} and p.cause = ${d.cause} and p.delivered_at is null and p.told limit 1`;
      await tx`update posts set told = true where id in ${tx(touched.map((x) => x.id))}`;
      if (told.length) continue;
      await toGeneral(tx, deps.apps, d.person, d.unsure ? "lineMaybeLanded" : "lineNotDelivered", { chat: listed([...new Set(touched.map((x) => x.name))]), cause: d.cause }, deps.clock.now());
    }
  });
}

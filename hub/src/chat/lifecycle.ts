import { machineShown } from "../sync/copies.ts";
import { checkAddedPerson } from "./rights.ts";
import { usedServers, serverFolders } from "./servers.ts";
import { engineProgram } from "../engines/installed.ts";
import { runProgram } from "../runner.ts";
import type { Machine } from "../prerequisites.ts";
import type { SQL, TransactionSQL } from "bun";
import { sessionsOf } from "./sessions.ts";
import { voicePaths } from "../voice/media.ts";
import { joinedTo } from "../machines/joined.ts";
import { readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Clock } from "../clock.ts";
import { startable, type TurnDeps } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { presetFor, type Agents, type Engine } from "../engines/presets.ts";
import { linkFree, type Home } from "../home.ts";
import type { Log } from "../log.ts";
import { readSettings } from "../settings/settings.ts";
import { raiseIn, warningKey } from "../store/store.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { forGood, PlatformError, type ChatApp, type Platform, type TopicChange } from "./app.ts";
import { inTouch } from "./cards.ts";
import { continueBrief } from "./cutoff.ts";
import { Discord, logRead, RateLimited, type DiscordChannel } from "./discord.ts";
import { intoRoom, room, RoomHidden } from "./rooms.ts";
import { REPORTS, type Harvester } from "./harvest.ts";
import { personOf, PLATFORM_NAMES } from "./intake.ts";
import { closeChat, runningJobs, stopAsked } from "./jobs.ts";
import { AGENT_ID, freeName, nameKey, taken } from "./names.ts";
import { onlyBotWrites } from "./people.ts";
import { entryChat, listed, storeLine, type ChatRow, type Undo } from "./posts.ts";
import { eraseAndRecord } from "./tombstone.ts";
import { ask, claim, registerKind, type KindDeps, type QuestionRow } from "./questions.ts";
import { cannotRun, loginsHere, setupOf, type Setup } from "./setup.ts";
import { isTopic, Telegram } from "./telegram.ts";

// A chat's life after it is asked for (page 204): made in stored steps, archived and reopened, compacted, reconnected
// and deleted, and followed in Discord's channel list. Everything a person, a button, the Board or the chat's agent asks
// is a row of `requests`; the chats carry each one out here, the platform's part on the main machine and the engine's
// part on the chat's own machine, and each machine runs only the chats of its own.

export interface LifeDeps {
  home: Home;
  sql: SQL;
  clock: Clock;
  machine: string;
  log: Log;
  apps: Partial<Record<Platform, ChatApp>>;
  turn: TurnDeps;
  harvester: Harvester;
  /** The runtime's shutdown: a harvest or a handover running then ends with it (CH46 CH49). */
  ending: AbortSignal;
}

/** Runs a piece of work once at a time under its key, tracked by the runtime. */
export type Once = (key: string, work: () => Promise<unknown>) => void;

export type RequestKind = "archive" | "reopen" | "reconnect" | "compact" | "delete" | "change" | "retry" | "fresh" | "harvest" | "rename";

export interface RequestRow { id: number; chat: number; kind: RequestKind; person: number | null; from_chat: number | null; args: Record<string, any>; asked_at: Date; state: string; step: string | null; told: string[] }

export const kindDeps = (d: { sql: SQL; home: Home; clock: Clock }): KindDeps => ({ sql: d.sql, settingsFile: d.home.settings, clock: d.clock });

export async function chatOf(sql: SQL, id: number): Promise<ChatRow | null> {
  return (await sql`select * from chats where id = ${id}` as ChatRow[])[0] ?? null;
}

/**
 * Asks the chats to do something for a chat, admitted in one transaction: a second ask of the same kind with the same
 * arguments is the first one, and one with other arguments is kept, to run after it (CH44). A setup change closes the
 * chat to new turns in that same transaction, so no reply starts on the old setup once it is asked (EN15).
 */
export async function request(sql: SQL, r: { chat: number; kind: RequestKind; person?: number | null; from?: number | null; args?: Record<string, unknown>; at: Date }): Promise<number> {
  const run = async (tx: SQL) => {
    await tx`select id from chats where id = ${r.chat} for update`;
    const args = r.args ?? {};
    for (;;) {
      const made = await tx`with q as (insert into requests (chat, kind, person, from_chat, args, asked, asked_at) values (${r.chat}, ${r.kind}, ${r.person ?? null}, ${r.from ?? null}, ${args}, ${args}, ${r.at})
                                       on conflict (chat, kind, asked) where state = 'open' do nothing returning id),
                                  b as (update chats set changing = true where id = ${r.chat} and ${r.kind} in ('change', 'fresh'))
                             select id from q` as { id: number }[];
      const open = made[0] ?? (await tx`select id from requests where chat = ${r.chat} and kind = ${r.kind} and asked = ${args} and state = 'open'` as { id: number }[])[0];
      if (open) return Number(open.id);
    }
  };
  return "savepoint" in sql ? await (sql as TransactionSQL).savepoint(run) : await sql.begin(run);
}

/**
 * A person's own choice of a chat's setup, on its Board page or approved in a chat (EN15 AP13): the change, asked of
 * the chats. A question about the chat's setup that nobody answered yet is replaced by it, so a later Approve there
 * cannot undo it; a change still held by a refusal makes way for it when it next tries (`compactRun`).
 */
export async function chooseSetup(sql: SQL, r: { chat: number; person: number; from?: number | null; args: Record<string, unknown>; at: Date }): Promise<number> {
  return await sql.begin(async (tx) => {
    await tx`update questions set state = 'stale', decided_at = ${r.at}
             where kind = 'setup-change' and state = 'open' and (subject->>'chat')::bigint = ${r.chat}`;
    return await request(tx, { ...r, kind: "change" });
  });
}

/**
 * A request done, with the step it ended on when that says how, such as a held change a newer choice replaced. A
 * compact's or a change's done lets its chat's turns in again, unless another change of it is still asked or another
 * compact is past its question: those keep the chat closed to turns (CH44 EN15).
 */
export const done = async (sql: SQL, r: RequestRow, at: Date, step?: string) => {
  const run = async (tx: SQL) => {
    // Lock before taking the snapshot of pending requests, as their creation does (EN15 CH44).
    await tx`select id from chats where id = ${r.chat} for update`;
    await tx`update requests set state = 'done', done_at = ${at}, step = coalesce(${step ?? null}, step) where id = ${r.id}`;
    if (r.kind === "compact" || r.kind === "change" || r.kind === "fresh") {
      await tx`update chats set changing = exists (select 1 from requests q where q.chat = ${r.chat} and q.state = 'open'
                                                    and (q.kind in ('change', 'fresh') or (q.kind = 'compact' and q.step in ('waiting', 'harvesting'))))
                where id = ${r.chat}`;
    }
  };
  return "savepoint" in sql ? await (sql as TransactionSQL).savepoint(run) : await sql.begin(run);
};

export const stepTo = (sql: SQL, r: RequestRow, step: string, args: Record<string, unknown> = {}) => sql`update requests set step = ${step}, args = args || ${args} where id = ${r.id}`;
const toldOnce = async (sql: SQL, r: RequestRow, what: string) => (await sql`update requests set told = told || ${sql.array([what], "text")} where id = ${r.id} and not (${what} = any(told)) returning id`).length > 0;

/** A Hub line in a chat. */
export async function say(d: { sql: SQL; apps: LifeDeps["apps"]; clock: Clock }, chat: ChatRow | number | string | null, key: LineKey, slots: Record<string, string | number> = {}, silent = false): Promise<void> {
  // The store hands a chat's id as text: it is a bigint.
  const row = typeof chat === "number" || typeof chat === "string" ? await chatOf(d.sql, Number(chat)) : chat;
  if (row) await storeLine(d.sql, d.apps[row.platform], row, key, slots, d.clock.now(), null, silent);
}

/** A line to a person's General: where a chat's result goes when the chat itself is gone or has no place (CH50 CH52 CH56). */
export async function sayGeneral(d: { sql: SQL; apps: LifeDeps["apps"]; clock: Clock }, person: number, key: LineKey, slots: Record<string, string | number> = {}): Promise<void> {
  await say(d, await entryChat(d.sql, person), key, slots);
}

interface Folders { chats: string | null; chatsAll: string[]; archive: string | null; archives: string[]; me: string }
async function folders(d: LifeDeps, chat: ChatRow): Promise<Folders> {
  return serverFolders(d.sql, chat.server ?? null);
}

const discordOf = (d: LifeDeps): Discord | null => (d.apps.discord instanceof Discord ? d.apps.discord : null);
const telegramOf = (d: LifeDeps): Telegram | null => (d.apps.telegram instanceof Telegram ? d.apps.telegram : null);
const said = (e: unknown) => (e instanceof PlatformError ? e.said : String((e as Error)?.message ?? e));

/** Expected Discord pacing is a wait; an actual failed lifecycle step retains its warning (X29). */
function logStep(d: LifeDeps, e: unknown): void {
  if (e instanceof RateLimited) d.log.write(e.attempted ? "info" : "debug", "logStepWaits", { seconds: Math.max(1, Math.ceil((e.retryAt.getTime() - d.clock.now().getTime()) / 1000)) });
  else d.log.write("warning", "logStepFailed", { reason: said(e) });
}

// ---- The main machine: the platform's part ----

export interface MainState { lastRead: number; ignoredChannels?: Map<string, Map<string, string>> }

export async function lifeMain(d: LifeDeps, state: MainState): Promise<void> {
  const s = readSettings(d.home.settings).settings;
  const now = d.clock.now().getTime();
  if (now - state.lastRead >= s.channelRead * 1000) {
    state.lastRead = now;
    await followChannels(d, state.ignoredChannels ??= new Map());
  }
  await makingMain(d);
  for (const r of await d.sql`select * from requests where state = 'open' and kind in ('archive', 'reopen', 'reconnect', 'delete', 'retry', 'rename') order by id` as RequestRow[]) {
    if (r.kind === "retry") { await retryChat(d, r.chat); await done(d.sql, r, d.clock.now()); }
    else if (r.kind === "rename") await renameAsked(d, r);
    else if (r.kind === "archive") await archive(d, r);
    else if (r.kind === "reopen") await reopen(d, r);
    else if (r.kind === "reconnect") await reconnect(d, r);
    else await deleteMain(d, r);
  }
  await askGone(d);
  await chosenGone(d);
  await archivedResults(d);
}

/**
 * Discord's channel list, read every Channel read (CH14 CH37 CH52 CH09 CH56): a chat's channel moved into Archive
 * archives it and moved out reopens it; renamed, it renames the chat; deleted, it is gone and nothing is erased; a
 * channel made by hand in the chats' folder becomes a chat of the person who made it.
 */
async function followChannels(d: LifeDeps, ignored: Map<string, Map<string, string>>): Promise<void> {
  const discord = discordOf(d);
  if (!discord) return;
  const servers = await usedServers(d.sql);
  for (const server of ignored.keys()) if (!servers.includes(server)) ignored.delete(server);
  for (const server of servers) {
    if (!ignored.has(server)) ignored.set(server, new Map());
    await followServer(d, discord, server, ignored.get(server)!);
  }
}

async function followServer(d: LifeDeps, discord: Discord, server: string, ignored: Map<string, string>): Promise<void> {
  const f = await serverFolders(d.sql, server);
  let list: DiscordChannel[];
  try { list = await discord.channels(server); } catch (e) {
    logRead(d.log, e, d.clock.now(), said(e));
    return;
  }
  const at = d.clock.now();
  const byId = new Map(list.map((c) => [c.id, c]));
  // The bot's roles, read only while a refused channel waits on them; an unanswered read changes no verdict (CH09).
  let revision: Promise<string | null> | undefined;
  const rights = () => (revision ??= discord.permissionRevision(server).catch((e) => { logStep(d, e); return null; }));
  // A maker found to be no person is not looked up again until the channel is renamed or moved, or goes; a refused
  // protection waits as well for its overwrites or the bot's roles to change (CH09).
  for (const [id, seen] of ignored) {
    const ch = byId.get(id);
    if (!ch) { ignored.delete(id); continue; }
    if (!seen.startsWith(REFUSED)) { if (shapeOf(ch) !== seen) ignored.delete(id); continue; }
    const now = await rights();
    if (now !== null && refusedShape(ch, now) !== seen) ignored.delete(id);
  }
  const chats = await d.sql`select * from chats where platform = 'discord' and server = ${server} and place is not null order by id` as ChatRow[];
  for (const chat of chats) {
    if (chat.gone_at) continue;
    const hidden = warningKey(d.machine, "channel-hidden", String(chat.id));
    let ch: DiscordChannel | "deleted" | "hidden" | undefined = byId.get(chat.place);
    // The list leaves out what the bot cannot view: a channel missing from it is looked up by its id, and only
    // Discord's Unknown Channel means it was deleted (CH37). One the bot cannot view is hidden, which the Board warns
    // of, and is followed again once it shows.
    if (!ch) {
      try { ch = await discord.channel(chat.place); } catch (e) { logRead(d.log, e, d.clock.now(), said(e)); continue; }
      if (ch === "deleted") {
        if (chat.state !== "deleting") await d.sql`update chats set gone_at = ${at} where id = ${chat.id}`;
        continue;
      }
      if (ch === "hidden") {
        await raiseIn(d.sql, d.machine, { kind: "channel-hidden", subject: String(chat.id), what: { key: "channelHiddenWhat", slots: { chat: chat.name } }, todo: { key: "channelHiddenTodo" }, facts: [] }, at);
        continue;
      }
    }
    await d.sql`delete from warnings where key = ${hidden}`;
    const inArchive = f.archives.includes(ch.parent_id ?? "");
    // A General never goes offline: moved into Archive, it is moved back and says why (CH32).
    if (inArchive && chat.general) await generalBack(d, discord, chat);
    else if (chat.general) await d.sql`delete from told where cause = ${generalKept(chat)}`;
    else if (inArchive && chat.state === "open") await request(d.sql, { chat: chat.id, kind: "archive", at });
    // Moved out of Archive, wherever to, it reopens (CH14).
    else if (!inArchive && chat.state === "archived") {
      const [last] = await d.sql`select id, args from requests where chat = ${chat.id} and kind in ('archive', 'reopen') and state = 'done' order by id desc limit 1`;
      const refusedParent = last && "refusedParent" in last.args ? last.args.refusedParent : undefined;
      // An archive that could not view its channel learns where the channel is on first sight, which is no reopen.
      if (refusedParent === UNSEEN) await d.sql`update requests set args = args || ${JSON.stringify({ refusedParent: ch.parent_id ?? null })}::text::jsonb where id = ${last!.id}`;
      // A refused move, or a refused reopen, left the channel here; seeing it here again is not a person's reopen.
      else if (refusedParent !== undefined && refusedParent === (ch.parent_id ?? null)) { /* where it was left */ }
      else {
        // Left with no folder because its Archive category was deleted: it goes into the Archive made again (CH11).
        let orphan = false;
        if (!ch.parent_id && last && chat.archived_in && !byId.has(chat.archived_in)) {
          try { orphan = await discord.channel(chat.archived_in) === "deleted"; } catch (e) { logRead(d.log, e, d.clock.now(), said(e)); continue; }
        }
        if (orphan) await rehoused(d, discord, chat, ch, Number(last.id));
        else await request(d.sql, { chat: chat.id, kind: "reopen", at });
      }
    }
    if (inArchive && chat.state === "archived") {
      await d.sql`update requests set args = args - 'refusedParent' where chat = ${chat.id} and kind in ('archive', 'reopen') and args ? 'refusedParent'`;
      if (chat.archived_in !== ch.parent_id) await d.sql`update chats set archived_in = ${ch.parent_id ?? null} where id = ${chat.id}`;
    }
    if (!inArchive && (chat.general || chat.state === "open")) await inChats(d, discord, chat, ch, f, byId);
    // A rename is a new name shown, also one that compares as the old one, as an emoji added (CH52).
    const seen = chat.channel_name;
    if (seen === null ? nameKey(ch.name) !== chat.name_key : ch.name !== seen) await renamed(d, chat, ch.name);
    else if (seen === null) await d.sql`update chats set channel_name = ${ch.name} where id = ${chat.id}`;
  }
  // No audit log to read, or a server stopped by a right it lacks, whose one warning names View Audit Log among the
  // others: no channel made by hand is looked up until the right is there (CH09 IH15).
  if (!f.chats || (await d.sql`select 1 from warnings where (kind = 'bot-feature-rights' and what->>'key' = 'rightsAuditWhat' and key like ${`%:discord:${server}:%`})
                                 or (kind = 'bot-rights' and key like ${`%bot-rights:discord:${server}:server`})`).length) return;
  const bound = new Set(chats.map((c) => c.place));
  // A deleted chat's channel Discord refused to delete is no channel made by hand: its history was deleted (CH25).
  for (const t of await d.sql`select erased->>'channel' as channel from tombstones where erased ? 'channel'` as { channel: string }[]) bound.add(t.channel);
  // A channel the Hub is making, whose answer never came, is its own and no channel made by hand (CH61).
  const making = new Set((await d.sql`select c.name_key from chats c join chat_steps s on s.chat = c.id and s.step = 'channel' where s.state <> 'done' and c.server = ${server}` as { name_key: string }[]).map((r) => r.name_key));
  for (const ch of list) {
    if (ch.type !== 0 || !f.chatsAll.includes(ch.parent_id ?? "") || bound.has(ch.id) || making.has(nameKey(ch.name))) continue;
    if (ignored.has(ch.id)) continue;
    await madeByHand(d, discord, server, ch, ignored, rights);
  }
}

/** What a person changes of a channel by hand: its name and its folder. A new message changes neither. */
const shapeOf = (ch: DiscordChannel): string => JSON.stringify([ch.name, ch.parent_id ?? null]);
const REFUSED = "refused:";
/** A channel whose protection Discord refused, with what could make Discord permit it next time. */
const refusedShape = (ch: DiscordChannel, rights: string): string => REFUSED + JSON.stringify([shapeOf(ch), ch.permission_overwrites ?? [], rights]);

/**
 * An open chat's or a General's channel: the Chats category it is in is kept, and forgotten when the channel leaves it
 * while it stands, so only a channel left with no category by that category's deletion goes into the Chats made again
 * (CH02). A move Discord refuses for good ends with one line, and the channel stays where it is.
 */
async function inChats(d: LifeDeps, discord: Discord, chat: ChatRow, ch: DiscordChannel, f: Folders, byId: Map<string, DiscordChannel>): Promise<void> {
  const parent = ch.parent_id ?? null;
  const keep = (id: string | null) => chat.chats_in === id ? undefined : d.sql`update chats set chats_in = ${id} where id = ${chat.id}`;
  if (parent && f.chatsAll.includes(parent)) { await keep(parent); return; }
  if (!chat.chats_in) return;
  if (parent || byId.has(chat.chats_in)) { await keep(null); return; }
  let there: Awaited<ReturnType<Discord["channel"]>>;
  try { there = await discord.channel(chat.chats_in); } catch (e) { logRead(d.log, e, d.clock.now(), said(e)); return; }
  // A Chats the bot cannot view stands: the channel was moved out of it.
  if (there !== "deleted") { await keep(null); return; }
  try {
    await intoChats(d, discord, chat, (room) => discord.modifyChannel(ch.id, { parent: room }));
  } catch (e) {
    logStep(d, e);
    if (!forGood(e)) return;
    await d.sql.begin(async (tx) => {
      await tx`update chats set chats_in = null where id = ${chat.id}`;
      await sayGeneral({ ...d, sql: tx }, chat.person, "lineChatsUnmoved", { chat: chat.name, reason: e instanceof RoomHidden ? said(e) : line("reasonChatsUnmoved", { said: said(e) }) });
    });
  }
}

/** Names a chat's channel or topic, and gives the name it then shows. */
async function retitle(d: LifeDeps, chat: Pick<ChatRow, "platform" | "place">, name: string): Promise<string> {
  if (chat.platform === "discord") return (await discordOf(d)!.modifyChannel(chat.place, { name })).name;
  await telegramOf(d)!.renameTopic(chat.place, name);
  return name;
}

/**
 * A chat takes a name, renamed by hand in its app or asked in words (CH52 CH63): the next free number when another chat
 * uses it, its channel or topic renamed to that unless it already shows it, and the store kept to the name it shows, so
 * the next channel read sees no rename of its own. The app's refusal is thrown, and nothing is stored then.
 */
async function nameChat(d: LifeDeps, chat: ChatRow, wanted: string, shown: string | null): Promise<{ name: string; taken: boolean }> {
  const used = await taken(d.sql, wanted, chat.id, chat.general && chat.platform === "discord");
  const name = used ? await freeName(d.sql, wanted, chat.id) : wanted;
  const channel = name === shown ? shown : await retitle(d, chat, name);
  await d.sql`update chats set name = ${name}, name_key = ${nameKey(name)}, channel_name = ${channel} where id = ${chat.id}`;
  return { name, taken: used };
}

/** A channel or a topic renamed by hand renames the chat; a name another chat uses gets the next free number, and General says so (CH52). */
async function renamed(d: LifeDeps, chat: ChatRow, name: string): Promise<void> {
  if (AGENT_ID.test(nameKey(name))) {
    try { await retitle(d, chat, chat.name); } catch (e) { await renameRefused(d, chat, name, e, "reasonNameAgentId"); return; }
    await sayGeneral(d, chat.person, "chatNameIsAgentId", { chat: name });
    return;
  }
  let got: { name: string; taken: boolean };
  try { got = await nameChat(d, chat, name, name); } catch (e) { await renameRefused(d, chat, name, e, "reasonNameTaken"); return; }
  if (got.taken) await sayGeneral(d, chat.person, "lineRenamedTaken", { old: chat.name, name, new: got.name });
}

/**
 * Why a chat takes no rename at all, in CH63's words, or null when it can be renamed. A rename in words and the Board's
 * Rename both ask this, and the Board offers its press only where it is null (BD72).
 */
export function renameBarred(chat: ChatRow): Line | null {
  if (chat.platform === "telegram" && chat.place && !isTopic(chat.place)) return line("chatRenameTelegram", { chat: chat.name });
  if (chat.general) return line("chatGeneralNamed", { chat: chat.name });
  if (chat.gone_at) return line(chat.platform === "telegram" ? "chatRenameTopicGone" : "chatRenameGone", { chat: chat.name });
  if (chat.state !== "open" && chat.state !== "archived") return line("chatNotOpen", { chat: chat.name });
  return null;
}

/** Why a chat is not renamed to the name asked, the chat first and then the name, or null when the rename is asked (CH63 BD72). */
export function renameRefusal(chat: ChatRow, wanted: string): Line | null {
  const barred = renameBarred(chat);
  if (barred) return barred;
  if (!nameKey(wanted)) return line("chatRenameNoName", { chat: chat.name });
  if (wanted.trim() === chat.name) return line("chatRenameSame", { chat: chat.name });
  if (AGENT_ID.test(nameKey(wanted))) return line("chatNameIsAgentId", { chat: wanted });
  return null;
}

/**
 * A rename asked in words or on the Board (CH63 BD72), done at once where the chat is: the reply names the name
 * it got, with the next free number when another chat uses the one asked, and a refusal for good is said there once,
 * the chat keeping its name. A rename from the Board has no chat it was asked in, so its reply goes to the chat itself.
 */
async function renameAsked(d: LifeDeps, r: RequestRow): Promise<void> {
  const at = d.clock.now();
  const chat = await chatOf(d.sql, r.chat);
  if (!chat || !d.apps[chat.platform] || !chat.place || chat.gone_at) { await done(d.sql, r, at); return; }
  const wanted = String(r.args.name);
  let got: { name: string; taken: boolean };
  try { got = await nameChat(d, chat, wanted, null); } catch (e) {
    logStep(d, e);
    if (!forGood(e)) return;
    await d.sql.begin(async (tx) => {
      await done(tx, r, at);
      await say({ ...d, sql: tx }, whereTo(r), "chatRenameRefused", { chat: chat.name, platform: line(PLATFORM_NAMES[chat.platform]), said: said(e) });
    });
    return;
  }
  await done(d.sql, r, at);
  await say(d, whereTo(r), got.taken ? "chatRenamedTaken" : "chatRenamed", { old: chat.name, new: got.name, other: wanted });
}

/**
 * A rename Discord refuses for good ends with one line, and the chat keeps its name: the name the channel shows is kept
 * as seen, so the next channel read finds no new rename and asks nothing again (CH52 X35). Telegram tells of a rename
 * only once, so there any failure ends it.
 */
async function renameRefused(d: LifeDeps, chat: ChatRow, name: string, e: unknown, why: LineKey): Promise<void> {
  logStep(d, e);
  if (chat.platform === "discord" && !forGood(e)) return;
  await d.sql.begin(async (tx) => {
    await tx`update chats set channel_name = ${name} where id = ${chat.id}`;
    await sayGeneral({ ...d, sql: tx }, chat.person, "lineRenameRefused", { old: chat.name, name, why: line(why), platform: line(PLATFORM_NAMES[chat.platform]), said: said(e) });
  });
}

/** What keeps a General Discord refused to move out of Archive where it is, until it moves (CH32 X35). */
const generalKept = (chat: ChatRow) => `discord-general-archived|${chat.place}`;

/**
 * A General moved into Archive goes back to the chats' folder, and says it is never archived (CH32). A move Discord
 * refuses for good ends with one line, and is not asked again while the channel stays in Archive.
 */
async function generalBack(d: LifeDeps, discord: Discord, chat: ChatRow): Promise<void> {
  if ((await d.sql`select 1 from told where cause = ${generalKept(chat)}`).length) return;
  try { await intoChats(d, discord, chat, (room) => discord.modifyChannel(chat.place, { parent: room })); } catch (e) {
    logStep(d, e);
    if (!forGood(e)) return;
    const reason = e instanceof RoomHidden ? said(e) : line("reasonGeneralBackRefused", { said: said(e) });
    await d.sql.begin(async (tx) => {
      await tx`insert into told (cause, person, at) values (${generalKept(chat)}, ${chat.person}, ${d.clock.now()}) on conflict do nothing`;
      await say({ ...d, sql: tx }, chat, "lineGeneralBackRefused", { chat: chat.name, reason });
    });
    return;
  }
  await say(d, chat, "chatGeneralStays", { chat: chat.name });
}

/** What keeps a channel made by hand whose rename Discord refused for good unbound, with the name it was refused at. */
const handRenamed = (channel: string) => `discord-hand-rename|${channel}|`;

/**
 * A channel made by hand in the chats' folder: a chat of the person who made it, with their own defaults and no
 * preview (CH09); a name another chat uses gets the next free number, and their General says so (CH56).
 */
async function madeByHand(d: LifeDeps, discord: Discord, server: string, ch: DiscordChannel, ignored: Map<string, string>, rights: () => Promise<string | null>): Promise<void> {
  // A rename Discord refused for good is not asked again, nor the audit log read for it, while the channel keeps that
  // name and another chat holds it, also after a restart (CH56 X35). The store says both, so no Discord call is made.
  const renaming = handRenamed(ch.id);
  const refusedName = (await d.sql`select cause from told where starts_with(cause, ${renaming})` as { cause: string }[])[0]?.cause;
  if (refusedName !== undefined) {
    if (refusedName === renaming + ch.name && await taken(d.sql, ch.name)) return;
    await d.sql`delete from told where starts_with(cause, ${renaming})`;
  }
  let maker: string | null;
  try { maker = await discord.madeBy(ch.id, server); } catch { return; }
  const person = maker ? await personOf(d.sql, "discord", maker) : null;
  if (person === null) { ignored.set(ch.id, shapeOf(ch)); return; }
  if (AGENT_ID.test(nameKey(ch.name))) {
    ignored.set(ch.id, shapeOf(ch));
    await sayGeneral(d, person, "chatNameIsAgentId", { chat: ch.name });
    return;
  }
  try { await discord.protectPersonalChannel(ch, server, maker!); } catch (e) {
    logStep(d, e);
    if (forGood(e)) {
      // The overwrites as the refusal left them, since a partial rewrite is no change made by a person.
      const current = await discord.channel(ch.id).catch(() => ch);
      ignored.set(ch.id, refusedShape(typeof current === "string" ? ch : current, (await rights()) ?? ""));
      // Its maker hears it once for the channel, also after a restart or another try on changed rights (X35).
      await d.sql.begin(async tx => {
        const first = await tx`insert into told (cause, person, at) values (${`discord-unprotected|${ch.id}`}, ${person}, ${d.clock.now()}) on conflict do nothing returning person`;
        if (first.length) await sayGeneral({ ...d, sql: tx }, person, "lineManualUnprotected", { chat: ch.name });
      });
    }
    return;
  }
  let name = ch.name;
  let shown = ch.name;
  let other: string | null = null;
  if (await taken(d.sql, name)) {
    other = await holderOf(d.sql, name);
    name = await freeName(d.sql, ch.name);
    try { shown = (await discord.modifyChannel(ch.id, { name })).name; } catch (e) {
      logStep(d, e);
      if (!forGood(e)) return;
      // One line for the name, in the same transaction as what keeps it from being asked again (X35); no entry among
      // the ignored, which would outlast the other chat giving the name up.
      await d.sql.begin(async (tx) => {
        await tx`insert into told (cause, person, at) values (${renaming + ch.name}, ${person}, ${d.clock.now()}) on conflict do nothing`;
        await sayGeneral({ ...d, sql: tx }, person, "lineMadeByHandRenameRefused", { chat: ch.name, other: other ?? ch.name, said: said(e) });
      });
      return;
    }
  }
  await bindByHand(d, person, { platform: "discord", place: ch.id, server, cursor: ch.id }, name, shown);
  if (other !== null) await sayGeneral(d, person, "lineMadeByHandRenamed", { old: ch.name, other, new: name });
}

/** The name as the chat that has it writes it. */
const holderOf = async (sql: SQL, name: string): Promise<string> => (await sql`select name from chats where name_key = ${nameKey(name)}` as { name: string }[])[0]?.name ?? name;

/** The chat of a channel or a topic made by hand, with its maker's own defaults (CH09). */
async function bindByHand(d: LifeDeps, person: number, where: { platform: Platform; place: string; server: string | null; cursor: string | null }, name: string, shown: string): Promise<void> {
  const agents = readSettings(d.home.settings).agents;
  const chosen = presetFor(agents, String(person));
  await d.sql`insert into chats (person, platform, place, server, name, name_key, machine, preset, preset_follows, model, engine, cursor, channel_name, added_at)
              values (${person}, ${where.platform}, ${where.place}, ${where.server}, ${name}, ${nameKey(name)}, ${chosen?.machine ?? agents.householdMachine ?? d.machine}, ${chosen?.id ?? null}, true,
                      null, ${chosen?.preset.engine ?? null}, ${where.cursor}, ${shown}, ${d.clock.now()})`;
}

/**
 * A topic a person made or renamed by hand in their private chat with the bot, as Telegram's service message tells it:
 * renamed, it renames its chat (CH52); one no chat holds becomes a chat of theirs (CH09), also once it is renamed after
 * its first name was refused. A used name gets the next free number (CH56); a topic Telegram would not rename keeps its
 * title, and the chat its number (CH59). The same change handed out again changes nothing.
 */
export async function topicByHand(d: LifeDeps, t: TopicChange): Promise<void> {
  const person = await personOf(d.sql, "telegram", t.account);
  if (person === null) return;
  const chat = (await d.sql`select * from chats where platform = 'telegram' and place = ${t.place}` as ChatRow[])[0];
  if (chat) { if (t.name !== (chat.channel_name ?? chat.name)) await renamed(d, chat, t.name); return; }
  if (AGENT_ID.test(nameKey(t.name))) { await sayGeneral(d, person, "chatNameIsAgentId", { chat: t.name }); return; }
  const other = await taken(d.sql, t.name) ? await holderOf(d.sql, t.name) : null;
  const name = other === null ? t.name : await freeName(d.sql, t.name);
  let shown = t.name;
  if (other !== null) { try { shown = await retitle(d, { platform: "telegram", place: t.place }, name); } catch (e) { logStep(d, e); } }
  await bindByHand(d, person, { platform: "telegram", place: t.place, server: null, cursor: null }, name, shown);
  if (other !== null) await sayGeneral(d, person, "lineTopicByHandRenamed", { old: t.name, other, new: name });
}

/**
 * An archived chat's channel left with no folder by its Archive category's deletion goes into the Archive made again,
 * read only as it was (CH11). A move Discord refuses for good ends with one line, and the channel left where it is is
 * no reopen; one the person moves later is (CH14 X35).
 */
async function rehoused(d: LifeDeps, discord: Discord, chat: ChatRow, ch: DiscordChannel, last: number): Promise<void> {
  try {
    const moved = await intoArchiveRoom(d, discord, chat, (room) => discord.modifyChannel(ch.id, { parent: room }));
    await d.sql`update chats set archived_in = ${moved.parent_id ?? null} where id = ${chat.id}`;
  } catch (e) {
    logStep(d, e);
    if (!forGood(e)) return;
    await d.sql.begin(async (tx) => {
      await tx`update requests set args = args || ${JSON.stringify({ refusedParent: null })}::text::jsonb where id = ${last}`;
      await sayGeneral({ ...d, sql: tx }, chat.person, e instanceof RoomHidden ? "lineArchiveCategoryHidden" : "lineArchiveUnmoved", { chat: chat.name, jobs: "" });
    });
  }
}

// ---- Making a chat (CH01 to CH08, CH34, CH61) ----

export const STEPS = ["channel", "brief", "agent"] as const;
type Step = (typeof STEPS)[number];
interface StepRow { chat: number; step: Step; ordinal: number; state: "todo" | "done" | "failed" | "unknown"; result: Record<string, any> | null; cause: string | null; asked_from: number | null; told: boolean }

/** A step as a person reads it. */
export const stepWords = (step: Step, machine: string, platform: Platform): Line => step === "channel" ? line(platform === "telegram" ? "stepTopic" : "stepChannel") : step === "brief" ? line("stepBrief") : line("stepAgent", { machine });

/** The first step of a chat being made that is not done, or null. */
async function nextStep(sql: SQL, chat: number): Promise<StepRow | null> {
  return (await sql`select * from chat_steps where chat = ${chat} and state <> 'done' order by ordinal limit 1` as StepRow[])[0] ?? null;
}

const stepDone = (sql: SQL, s: StepRow, result: Record<string, unknown>) => sql`update chat_steps set state = 'done', result = ${{ ...(s.result ?? {}), ...result }}, cause = null where chat = ${s.chat} and step = ${s.step}`;
const stepFailed = (sql: SQL, s: StepRow, state: "failed" | "unknown", cause: string, result: Record<string, unknown> = {}) =>
  sql`update chat_steps set state = ${state}, cause = ${cause}, told = false, result = ${{ ...(s.result ?? {}), ...result }} where chat = ${s.chat} and step = ${s.step}`;

async function makingMain(d: LifeDeps): Promise<void> {
  const chats = await d.sql`select * from chats where state = 'making' order by id` as ChatRow[];
  for (const chat of chats) {
    const s = await nextStep(d.sql, chat.id);
    if (!s) continue;
    if (s.state === "failed" || s.state === "unknown") {
      if (!s.told) await toldFailed(d, chat, s);
      continue;
    }
    if (s.step === "channel") await (chat.platform === "telegram" ? topicStep(d, chat, s) : channelStep(d, chat, s));
    else if (s.step === "brief") await briefStep(d, chat, s);
    else if (chat.machine !== d.machine && !s.result?.waitTold && !(await inTouch(d.sql, chat.machine, d.machine, d.clock.now()))) {
      // The machine it runs on is out of touch: the chat is made and waits for it, with no second approval (CH08).
      await d.sql`update chat_steps set result = ${{ ...(s.result ?? {}), waitTold: true }} where chat = ${chat.id} and step = 'agent'`;
      const machine = await machineShown(d.sql, chat.machine);
      await say(d, s.asked_from, "lineChatMadeWaiting", { chat: chat.name, machine });
      await say(d, chat, "lineWaitingFor", { machine });
    }
  }
}

/** Makes the chat's topic in its person's private chat with the bot; a failed making says why, and Retry makes it again (CH34 CH61). */
async function topicStep(d: LifeDeps, chat: ChatRow, s: StepRow): Promise<void> {
  const telegram = telegramOf(d);
  if (!telegram) return;
  const made = await newTopic(d, telegram, chat);
  if ("cause" in made) { await stepFailed(d.sql, s, made.unsure ? "unknown" : "failed", made.cause); return; }
  await d.sql.begin(async (tx) => {
    await tx`update chats set place = ${made.place}, channel_name = ${chat.name} where id = ${chat.id}`;
    await stepDone(tx, s, { channel: made.place });
  });
}

/**
 * A new topic for a chat, or why there is none. The Bot API has no list of topics, so a making whose answer was lost
 * cannot be looked up: it is said, and only its person's next ask makes another. A refusal, too many requests among
 * them, made nothing.
 */
async function newTopic(d: LifeDeps, telegram: Telegram, chat: ChatRow): Promise<{ place: string } | { cause: Line; unsure: boolean }> {
  try {
    if (!(await telegram.topicsOn())) return { cause: line("causeTopicsOff"), unsure: false };
    // A private chat's id is its person's account (Bot API: sendMessage to a user), as their General's place is.
    const [account] = await d.sql`select account from accounts where person = ${chat.person} and platform = 'telegram'` as { account: string }[];
    return { place: await telegram.makeTopic(account!.account, chat.name) };
  } catch (e) {
    logStep(d, e);
    const refused = e instanceof PlatformError && e.status >= 400 && e.status < 500;
    return refused ? { cause: line("causeRefused", { platform: line("platformTelegram"), said: said(e) }), unsure: false } : { cause: line("causeTopicNoAnswer"), unsure: true };
  }
}

/**
 * The chat's channel in the chats' folder. When an earlier try got no answer, the channel may be there: the Hub first
 * finds that creation in Discord's audit log and reads its channel by id, so no second channel is made
 * (CH61).
 */
async function channelStep(d: LifeDeps, chat: ChatRow, s: StepRow): Promise<void> {
  const discord = discordOf(d);
  if (!discord) return;
  if (s.result?.retryAt && new Date(s.result.retryAt) > d.clock.now()) return;
  let ch: DiscordChannel | undefined;
  try {
    const creation = s.result?.creation ?? crypto.randomUUID();
    s.result = { ...(s.result ?? {}), creation };
    await d.sql`update chat_steps set result = ${s.result} where chat = ${chat.id} and step = 'channel'`;
    if (s.result.unsure) ch = await madeBefore(d, discord, chat, s.result, async (tx) => {
      await tx`update chat_steps set result = ${s.result} where chat = ${chat.id} and step = 'channel'`;
    }, null);
    if (!ch) {
      // The Chats category with room is read before anything is made, so a read that fails makes nothing uncertain.
      // The channel gets no permissions of its own: the server is its person's own (CH02 IH26).
      const first = await room(d.sql, discord, chat.server!, "chats", []).catch((e) => { throw new RoomRead(e); });
      ch = await intoChats(d, discord, chat, (into) => discord.makeChannel({ name: chat.name, type: 0, ...(into ? { parent_id: into } : {}) }, chat.server!, creation), first);
    }
  } catch (caught) {
    if (caught instanceof EvidenceWait) return;
    const e = caught instanceof RoomRead ? caught.error : caught;
    // Discord rejected or deferred this request explicitly: it did not create an uncertain channel.
    if (e instanceof RateLimited) {
      await d.sql`update chat_steps set cause = ${line("causeDiscordRateLimited")},
        result = ${{ ...(s.result ?? {}), retryAt: e.retryAt.toISOString() }} where chat = ${s.chat} and step = ${s.step}`;
      return;
    }
    const known = forGood(e);
    if (caught instanceof RoomRead) {
      // A hidden Chats category is the cause, said as it is (CH02).
      if (known) await stepFailed(d.sql, s, "failed", e instanceof RoomHidden ? said(e) : line("causeRefused", { platform: line("platformDiscord"), said: said(e) }));
      else logStep(d, e);
      return;
    }
    await stepFailed(d.sql, s, known ? "failed" : "unknown", known ? line("causeRefused", { platform: line("platformDiscord"), said: said(e) }) : line("causeNoAnswer"), { unsure: !known || !!s.result?.unsure, evidenceAt: s.result?.unsure ? s.result.evidenceAt : new Date(d.clock.now().getTime() + 30_000).toISOString() });
    return;
  }
  await d.sql.begin(async (tx) => {
    await tx`update chats set place = ${ch!.id}, cursor = ${ch!.id}, channel_name = ${ch!.name} where id = ${chat.id}`;
    await stepDone(tx, s, { channel: ch!.id, unsure: false });
  });
}

/** A failed read of the server's categories before a channel is made: nothing was asked of Discord to make. */
class RoomRead extends Error { constructor(readonly error: unknown) { super("room read"); } }

/** Recover by the request's creation identity, including channels absent from the visible list (CH25 CH53 CH61). */
class EvidenceWait extends Error {}
/** A channel found by its creation record that the bot may not view: a permanent refusal until the person changes it. */
class ChannelHidden extends PlatformError { constructor() { super(403, line("reasonChannelHidden")); } }

async function madeBefore(d: LifeDeps, discord: Discord, chat: ChatRow, result: Record<string, any>, save: (tx: SQL) => Promise<unknown>, req: number | null): Promise<DiscordChannel | undefined> {
  // Wait once for delayed audit evidence; an empty or unreadable log after this window resolves the attempt.
  if (new Date(result.evidenceAt) > d.clock.now()) throw new EvidenceWait();
  let id: string | null = null;
  try { id = await discord.createdChannel(chat.server!, result.creation); }
  catch (e) { if (e instanceof RateLimited) throw e; }
  if (id) {
    const ch = await discord.channel(id);
    // Found but hidden from the bot: nothing it can bind or delete, and reading again each second changes nothing.
    if (ch === "hidden") throw new ChannelHidden();
    return ch === "deleted" ? undefined : ch;
  }
  result.unsure = false;
  await d.sql.begin(async tx => {
    await save(tx);
    // A request whose next creation gets no answer either resolves again later: its person hears it once (X35).
    const first = req === null || (await tx`update requests set told = told || ${tx.array(["creationAbsent"], "text")}
                                             where id = ${req} and not ('creationAbsent' = any(told)) returning id`).length > 0;
    if (first) await sayGeneral({ ...d, sql: tx }, chat.person, "lineCreationAbsent", { chat: chat.name });
  });
  return undefined;
}

/** The starting brief: the chat's first message, labelled as the brief, which the agent reads as no request (CH07 CH38). */
async function briefStep(d: LifeDeps, chat: ChatRow, s: StepRow): Promise<void> {
  const brief = String(s.result?.brief ?? "");
  const at = d.clock.now();
  await d.sql.begin(async (tx) => {
    await tx`insert into messages (chat, platform_id, person, kind, text, received_at) values (${chat.id}, ${`brief-${chat.id}`}, ${chat.person}, 'brief', ${brief}, ${at})
             on conflict (chat, platform_id) do nothing`;
    await storeLine(tx, d.apps[chat.platform], chat, "lineBrief", { brief }, at);
    await stepDone(tx, s, {});
    // The preview's message turns into the link as soon as the chat is there to open, never after its agent's whole first answer.
    if (s.result?.question) await tx`update questions set subject = subject || ${{ place: chat.place }}::jsonb, version = version + 1 where id = ${Number(s.result.question)} and state = 'approved'`;
  });
}

/** A step that failed: the chat that asked says which, with Retry (CH34). */
async function toldFailed(d: LifeDeps, chat: ChatRow, s: StepRow): Promise<void> {
  await d.sql`update chat_steps set told = true where chat = ${chat.id} and step = ${s.step}`;
  if (s.asked_from === null) return;
  await ask(kindDeps(d), { chat: s.asked_from, person: chat.person, kind: "retry", proposal: { chat: chat.id } }, d.clock.now());
}

/**
 * On the chat's machine: its agent can start there, the program there and its login or key (CH34 EN17 EN20). Then the
 * chat's turns take its starting brief, and the step is done only once the engine really ran it (`agentRan`).
 */
async function agentStep(d: LifeDeps, chat: ChatRow, s: StepRow): Promise<void> {
  const agents = readSettings(d.home.settings).agents;
  const setup = setupOf(agents, chat);
  let cause: Line | null = null;
  if (!setup) cause = line("lineNoPreset");
  else cause = await cannotStart(d, agents, setup, chat.machine, chat.person);
  if (cause) { await stepFailed(d.sql, s, "failed", cause); return; }
  await d.sql`update chat_steps set result = ${{ ...(s.result ?? {}), starting: true }} where chat = ${chat.id} and step = 'agent'`;
}

/**
 * The starting brief's turn of a chat being made has ended: the agent started when its engine answered it, and the chat
 * is made; an engine that did not start fails the step with the engine's own reason, and Retry runs it again (CH34 CH61).
 */
export async function agentRan(d: { sql: SQL; apps: LifeDeps["apps"]; clock: Clock }, chat: ChatRow, outcome: string): Promise<void> {
  if (outcome === "none" || outcome === "waits") return;
  const s = await nextStep(d.sql, chat.id);
  if (s?.step !== "agent") return;
  if (outcome === "answered" || outcome === "refused") {
    await d.sql.begin(async (tx) => {
      await stepDone(tx, s, { starting: false });
      await tx`update chats set state = 'open' where id = ${chat.id} and state = 'making'`;
    });
    return;
  }
  const t = (await d.sql`select reason from turns where chat = ${chat.id} order by id desc limit 1` as { reason: string | null }[])[0];
  await stepFailed(d.sql, s, "failed", t?.reason ?? line("turnClosed"), { starting: false });
}

/**
 * Why a setup cannot start on this machine, or null: the driver's own check before a start, its program and its key,
 * then its plan's login here (EN17 EN20 EN22).
 */
export async function cannotStart(d: { home: Home; turn: TurnDeps; sql: SQL }, agents: Agents, setup: Setup, machine: string, person?: number): Promise<Line | null> {
  const ready = startable(d.turn, setup.preset);
  return "refused" in ready ? ready.refused : cannotRun(agents, setup.preset, await machineShown(d.sql, machine), await loginsHere(d.home, d.sql, machine), person === undefined ? undefined : String(person));
}

/** Retry, pressed or asked in words: the same chat goes on from the step that failed, with no new preview (CH61). */
export async function retryChat(d: { sql: SQL; apps: LifeDeps["apps"]; clock: Clock }, chatId: number): Promise<boolean> {
  const rows = await d.sql`update chat_steps set state = 'todo', told = false, cause = null where chat = ${chatId} and state in ('failed', 'unknown') returning *` as StepRow[];
  const s = rows.sort((a, b) => a.ordinal - b.ordinal)[0];
  if (!s) return false;
  const chat = (await chatOf(d.sql, chatId))!;
  // A brief whose turn failed goes to the agent again as a new message, a message's stamps written once (MS04): one
  // its engine was handed as a carry-on of it, never as it was (CT03); one never handed as itself (CT02).
  if (s.step === "agent" && !(await d.sql`select 1 from messages where chat = ${chatId} and kind in ('brief', 'carry-on') and outcome is null and answer is null`).length) {
    await d.sql.begin(async (tx) => {
      if (await continueBrief(tx, chatId, d.clock.now())) return;
      const brief = (await tx`select result->>'brief' as brief from chat_steps where chat = ${chatId} and step = 'brief'` as { brief: string | null }[])[0]?.brief ?? "";
      await tx`insert into messages (chat, platform_id, person, kind, text, received_at)
               values (${chatId}, ${`brief-${chatId}-${d.clock.now().getTime()}`}, ${chat.person}, 'brief', ${brief}, ${d.clock.now()})`;
    });
  }
  await say(d, s.asked_from, "lineRetrying", { chat: chat.name, step: stepWords(s.step, await machineShown(d.sql, chat.machine), chat.platform) });
  return true;
}

// ---- Archive and reopen (CH10 CH11 CH14 CH15 CH17 CH20) ----

const whereTo = (r: RequestRow) => r.from_chat ?? r.chat;

/** The Hub's own work for a chat, which an archive stops without naming: its agent's turns, handovers and kept-running session, its files' downloads and its voice notes' transcriptions (CH17). */
const HUB_OWN = ["turn", "handover", "file", "voice", "session"];

/**
 * An archive: the chat takes no new work, every job it started is asked to stop, and on Discord its channel moves into
 * Archive, where only the bot writes (IH28). It is done only once the jobs have stopped and the channel shows it; until
 * then the chat says why, once (CH15).
 */
async function archive(d: LifeDeps, r: RequestRow): Promise<void> {
  const at = d.clock.now();
  const chat = await chatOf(d.sql, r.chat);
  // A chat still being made on a machine retired as gone is archived too, its making ended where it stands (CT23).
  const making = chat?.state === "making" && (await d.sql`select 1 from in_touch where machine = ${chat.machine} and retired_gone_at is not null`).length > 0;
  if (!chat || (chat.state !== "open" && chat.state !== "archiving" && !making)) { await done(d.sql, r, at); return; }
  // A General is never archived, by any route (CH32).
  if (chat.general) { await done(d.sql, r, at); await say(d, whereTo(r), "chatGeneralStays", { chat: chat.name }); return; }
  if (making) await d.sql`update chat_steps set state = 'done', cause = null where chat = ${chat.id} and state <> 'done'`;
  if (r.step === null) {
    // The turn that asked for its own chat's archive answers first: stopped by it, it would look cut off (CH10).
    if (Number(r.from_chat) === Number(chat.id) && (await runningJobs(d.sql, chat.id)).some((j) => j.kind === "turn" && new Date(j.started_at) <= new Date(r.asked_at))) return;
    const jobs = await closeChat(d.sql, chat.id, "archiving", at, d.apps);
    await d.sql`update cards set stop_cause = 'archived' where chat = ${chat.id} and not settled`;
    await stepTo(d.sql, r, "stopping", { closed: at.toISOString(), jobs: [...new Set(jobs.filter((j) => !HUB_OWN.includes(j.kind)).map((j) => j.label))] });
    return;
  }
  // A job on a machine retired as gone ends with it: the Hub archives without the chat's agent (CT23).
  await d.sql`update jobs set stopped_at = ${at} where chat = ${chat.id} and stopped_at is null and machine in (select machine from in_touch where retired_gone_at is not null)`;
  const running = await runningJobs(d.sql, chat.id);
  let reason: Line | null = running.length ? line("reasonJobsRunning", { jobs: listed([...new Set(running.map((j) => j.label))]) }) : null;
  const discord = discordOf(d);
  let refused: LineKey | null = null;
  let refusedParent: string | null | undefined;
  // The Archive category the channel ended in, kept for a deletion of that category (CH11).
  let archivedIn: string | null = null;
  if (!reason && chat.platform === "discord" && discord && chat.place && !chat.gone_at) {
    try { archivedIn = (await intoArchive(d, discord, chat))?.parent_id ?? null; } catch (e) {
      if (forGood(e)) {
        await checkAddedPerson(d.home, d.sql, d.machine, at);
        // Where the refusal left the channel: unseen when the bot may not view it.
        let ch: DiscordChannel | null | typeof UNSEEN = UNSEEN;
        if (!(e instanceof ChannelHidden)) {
          try { ch = await channelNow(discord, chat.place); } catch (again) { if (!(again instanceof ChannelHidden)) { logStep(d, again); return; } }
        }
        const f = await folders(d, chat);
        if (ch === UNSEEN) { refused = "lineArchiveChannelHidden"; refusedParent = UNSEEN; }
        else {
          refused = f.archives.includes(ch?.parent_id ?? "") ? "lineArchiveUnprotected" : e instanceof RoomHidden ? "lineArchiveCategoryHidden" : "lineArchiveUnmoved";
          if (refused !== "lineArchiveUnprotected") refusedParent = ch?.parent_id ?? null;
          else archivedIn = ch?.parent_id ?? null;
        }
      } else reason = line("reasonArchiveIncomplete", { said: said(e) });
    }
  }
  if (reason) {
    if (at.getTime() - new Date(r.args.closed ?? r.asked_at).getTime() >= 10_000 && await toldOnce(d.sql, r, "notDone")) await say(d, whereTo(r), "lineArchiveNotDone", { chat: chat.name, reason });
    return;
  }
  const jobs = (r.args.jobs as string[] | undefined) ?? [];
  await d.sql.begin(async (tx) => {
    // The Chats it was in is forgotten: a reopen leaves the channel wherever it is then, and a later read records anew (CH02 CH20).
    await tx`update chats set state = 'archived', results_told = false, archived_in = ${archivedIn}, chats_in = null where id = ${chat.id}`;
    if (refusedParent !== undefined) await tx`update requests set args = args || ${JSON.stringify({ refusedParent })}::text::jsonb where id = ${r.id}`;
    await done(tx, r, at);
  });
  // A chat whose own channel the bot cannot view hears it in General.
  if (refused === "lineArchiveChannelHidden" && whereTo(r) === chat.id) await sayGeneral(d, chat.person, refused, { chat: chat.name, jobs: jobs.length ? line("lineArchivedJobs", { jobs: listed(jobs) }) : "" });
  else if (refused) await say(d, whereTo(r), refused, { chat: chat.name, jobs: jobs.length ? line("lineArchivedJobs", { jobs: listed(jobs) }) : "" });
  else await say(d, whereTo(r), "lineArchived", { chat: chat.name, jobs: jobs.length ? line("lineArchivedJobs", { jobs: listed(jobs) }) : "" });
}

type Overwrite = NonNullable<DiscordChannel["permission_overwrites"]>[number];

/**
 * A chat's channel by its id, as Discord has it now; null once deleted. One the bot cannot view is a permanent refusal,
 * which reading it again each second does not change (CH37 CH15).
 */
async function channelNow(discord: Discord, id: string): Promise<DiscordChannel | null> {
  const ch = await discord.channel(id);
  if (ch === "hidden") throw new ChannelHidden();
  return ch === "deleted" ? null : ch;
}

/** Where an archive left a channel it could not view: learned when the channel shows again. */
const UNSEEN = "unseen";

/**
 * The channel into Archive, read only for everyone but the bot (CH11). It keeps the folder the channel came from, Chats
 * for one the person moved into Archive themselves, and what the archive changed in each overwrite, so a reopen puts
 * back only that (CH20).
 */
async function intoArchive(d: LifeDeps, discord: Discord, chat: ChatRow): Promise<DiscordChannel | null> {
  const f = await folders(d, chat);
  let ch = await channelNow(discord, chat.place);
  if (!ch) return null;
  let before = chat.archived_overwrites as Overwrite[] | null;
  if (before === null) {
    before = ch.permission_overwrites ?? [];
    const from = f.archives.includes(ch.parent_id ?? "") ? f.chats : ch.parent_id ?? null;
    await d.sql`update chats set archived_overwrites = ${JSON.stringify(before)}::text::jsonb, archived_from = ${from} where id = ${chat.id}`;
  }
  const id = ch.id;
  if (!f.archives.includes(ch.parent_id ?? "")) ch = await intoArchiveRoom(d, discord, chat, (room) => discord.modifyChannel(id, { parent: room }));
  await archivedUndo(d, discord, chat.id, chat.server!, ch, f.me);
  return ch;
}

/**
 * A channel put into an Archive category with room, a new Archive set up as the install sets it (CH11 IH28). Discord
 * refuses an overwrite that grants a right the bot lacks itself, such as a thread right: as at the install, the new
 * category stays and the channel still goes in, with its own overwrites read only, and the rights check names the
 * missing right (IH15).
 */
async function intoArchiveRoom<T>(d: LifeDeps, discord: Discord, chat: ChatRow, put: (room: string) => Promise<T>): Promise<T> {
  const { me } = await folders(d, chat);
  const protect = async (category: DiscordChannel) => {
    try { await onlyBotWrites(discord, chat.server!, category, me); } catch (e) {
      if (!(e instanceof PlatformError) || e.status !== 403) throw e;
      logStep(d, e);
      await checkAddedPerson(d.home, d.sql, d.machine, d.clock.now());
    }
  };
  return intoRoom(d.sql, discord, chat.server!, "archive", (room) => put(room!), protect);
}

/**
 * A channel put into a Chats category with room, or into none on a server with no Chats category recorded (CH02). The
 * category it is put in is kept from the put itself, not from the next channel read, so a Chats deleted before that
 * read still brings the channel back.
 */
async function intoChats(d: LifeDeps, discord: Discord, chat: ChatRow, put: (room: string | null) => Promise<DiscordChannel>, first?: string | null): Promise<DiscordChannel> {
  const ch = await intoRoom(d.sql, discord, chat.server!, "chats", put, undefined, first);
  await d.sql`update chats set chats_in = ${ch.parent_id ?? null} where id = ${chat.id}`;
  return ch;
}

/**
 * Makes a channel write only for the bot and keeps, for each overwrite it changed, the bits it added and took away in
 * its allow and its deny, and whether it made the overwrite (CH11 CH20).
 */
async function archivedUndo(d: LifeDeps, discord: Discord, chat: number, server: string, ch: DiscordChannel, me: string): Promise<void> {
  await onlyBotWrites(discord, server, ch, me, async (was, now) => {
    const prior = (await d.sql`select archive_undo from chats where id = ${chat}`)[0]?.archive_undo as Undo[] | null;
    const undo = prior ?? [];
    const old = undo.find((u) => u.id === now.id);
    const bits = (o: Overwrite | undefined, k: "allow" | "deny") => BigInt(o?.[k] ?? 0);
    const merged = (k: "allow" | "deny") => {
      const on = bits(now, k) & ~bits(was, k), off = bits(was, k) & ~bits(now, k);
      const oldOn = BigInt(old?.[`${k}On`] ?? 0), oldOff = BigInt(old?.[`${k}Off`] ?? 0);
      return { [`${k}On`]: String((oldOn | (on & ~oldOff)) & ~off), [`${k}Off`]: String((oldOff | (off & ~oldOn)) & ~on) };
    };
    // Record only this successful overwrite, against what it was immediately before this attempt (CH20).
    const entry = { id: now.id, type: now.type, made: old?.made ?? !was, ...merged("allow"), ...merged("deny") };
    await d.sql`update chats set archive_undo = ${JSON.stringify([...undo.filter((u) => u.id !== now.id), entry])}::text::jsonb where id = ${chat}`;
  });
}

/**
 * Reopen: the channel back in the folder the archive took it from, a channel of no folder to none, and in each
 * overwrite the archive changed only the bits it changed put back, against the overwrite as it is now; one the archive
 * made goes once nothing else is left in it (CH20). Then the chat answers again (CH29).
 */
async function reopen(d: LifeDeps, r: RequestRow): Promise<void> {
  const at = d.clock.now();
  const chat = await chatOf(d.sql, r.chat);
  if (!chat || chat.state !== "archived") { await done(d.sql, r, at); return; }
  const discord = discordOf(d);
  if (chat.platform === "discord" && discord && chat.place && !chat.gone_at) {
    let ch: DiscordChannel | null = null;
    try {
      // A channel the person moved out of Archive stays where they put it.
      const f = await folders(d, chat);
      ch = await channelNow(discord, chat.place);
      const recorded = chat.archived_overwrites !== null;
      // Where it goes back to, found before anything is unlocked: a folder deleted since the archive is no place to go
      // back to, so the chat comes back to Chats; a full Chats has a successor, and a deleted Chats is made again (CH20).
      let back: string | null | undefined;
      let toChats = false;
      if (ch && f.archives.includes(ch.parent_id ?? "")) {
        back = recorded ? chat.archived_from : f.chats;
        if (back && !f.chatsAll.includes(back) && await discord.channel(back) === "deleted") back = f.chats;
        if (back && f.chatsAll.includes(back)) { back = await room(d.sql, discord, chat.server!, "chats", []); toChats = true; }
      }
      for (const u of ch ? chat.archive_undo ?? [] : []) {
        const o = ch!.permission_overwrites?.find((x) => x.id === u.id);
        const allow = (BigInt(o?.allow ?? 0) & ~BigInt(u.allowOn)) | BigInt(u.allowOff);
        const deny = (BigInt(o?.deny ?? 0) & ~BigInt(u.denyOn)) | BigInt(u.denyOff);
        if (u.made && allow === 0n && deny === 0n) { if (o) await discord.removeOverwrite(ch!.id, u.id); }
        else if (!o || BigInt(o.allow) !== allow || BigInt(o.deny) !== deny) await discord.setOverwrite(ch!.id, u.id, u.type, allow, deny);
      }
      const id = ch?.id;
      if (id && back !== undefined) {
        if (toChats) await intoChats(d, discord, chat, (room) => discord.modifyChannel(id, { parent: room }), back);
        else await discord.modifyChannel(id, { parent: back });
      }
    } catch (e) {
      if (forGood(e)) { await reopenRefused(d, r, chat, e, ch); return; }
      if (await toldOnce(d.sql, r, "notDone")) await say(d, whereTo(r), "lineReopenNotDone", { chat: chat.name, reason: said(e) });
      return;
    }
  }
  await d.sql.begin(async (tx) => {
    await tx`update chats set state = 'open', archived_overwrites = null, archived_from = null, archived_in = null, archive_undo = null where id = ${chat.id}`;
    // A chat of a machine retired as gone starts on the main machine, from its history (CT23).
    await tx`update chats set machine = ${d.machine}, session = null, session_login = null, session_preset = null where id = ${chat.id} and machine in (select machine from in_touch where retired_gone_at is not null)`;
    await tx`update cards set stop_cause = null where chat = ${chat.id}`;
    await done(tx, r, at);
  });
  await say(d, whereTo(r), "lineReopened", { chat: chat.name });
  if (whereTo(r) !== chat.id) await say(d, chat, "lineReopened", { chat: chat.name });
}

/**
 * A reopen Discord refuses for good ends with one line: the chat stays archived, as its channel does, and a reopen
 * after the repair opens it (CH20 X35). A channel the person moved out of Archive is kept where it was, so seeing it
 * there is no new reopen.
 */
async function reopenRefused(d: LifeDeps, r: RequestRow, chat: ChatRow, e: unknown, ch: DiscordChannel | null): Promise<void> {
  const at = d.clock.now();
  await checkAddedPerson(d.home, d.sql, d.machine, at);
  const hidden = e instanceof ChannelHidden;
  const key = "lineReopenRefused";
  const slots = { chat: chat.name, reason: hidden ? line("reasonChannelHidden") : e instanceof RoomHidden ? line("reasonChatsHidden") : line("reasonReopenRefused", { said: said(e) }) };
  await d.sql.begin(async (tx) => {
    if (ch) await tx`update requests set args = args || ${JSON.stringify({ refusedParent: ch.parent_id ?? null })}::text::jsonb where id = ${r.id}`;
    await done(tx, r, at);
    // A chat whose own channel the bot cannot view hears it in General.
    if (hidden && whereTo(r) === chat.id) await sayGeneral({ ...d, sql: tx }, chat.person, key, slots);
    else await say({ ...d, sql: tx }, whereTo(r), key, slots);
  });
}

/** Results for an archived chat are kept for its reopen, and General is told once (CH17). */
async function archivedResults(d: LifeDeps): Promise<void> {
  const rows = await d.sql`select c.id, c.name, c.person, count(m.id)::int as n from chats c join messages m on m.chat = c.id
                           where c.state = 'archived' and not c.results_told and m.kind = any(${d.sql.array(REPORTS, "text")}) and not m.taken and m.outcome is null
                           group by c.id, c.name, c.person` as { id: number; name: string; person: number; n: number }[];
  for (const r of rows) {
    await d.sql`update chats set results_told = true where id = ${r.id}`;
    await sayGeneral(d, r.person, "lineArchivedResults", { count: r.n, name: r.name });
  }
}

// ---- A channel gone, and reconnect (CH30 CH37 CH53) ----

/** General asks once, with Reconnect and Delete, about each chat whose channel was deleted, while General is there (CH30). */
async function askGone(d: LifeDeps): Promise<void> {
  const gone = await d.sql`select * from chats where gone_at is not null and not gone_asked and not general and state <> 'deleting' order by id` as ChatRow[];
  for (const chat of gone) {
    const general = await entryChat(d.sql, chat.person);
    if (!general || general.gone_at || !general.place) continue;
    await d.sql`update chats set gone_asked = true where id = ${chat.id}`;
    await ask(kindDeps(d), { chat: general.id, person: chat.person, kind: "channel-gone", proposal: { chat: chat.id } }, d.clock.now());
  }
}

/** The press on General's question: Reconnect runs now, Delete posts the delete preview (CH30 CH53). */
async function chosenGone(d: LifeDeps): Promise<void> {
  const rows = await d.sql`update questions set done_at = ${d.clock.now()} where kind = 'channel-gone' and state = 'chosen' and done_at is null returning *` as QuestionRow[];
  for (const q of rows) {
    const chat = Number(q.subject?.chat);
    if (q.answer === line("buttonReconnect")) await request(d.sql, { chat, kind: "reconnect", person: Number(q.person), from: Number(q.chat), at: d.clock.now() });
    else await ask(kindDeps(d), { chat: Number(q.chat), person: Number(q.person), kind: "delete", proposal: { chat } }, d.clock.now()).catch(() => {});
  }
}

/** A new channel with the chat's name where the old one was, bound to the same chat and agent (CH53). */
async function reconnect(d: LifeDeps, r: RequestRow): Promise<void> {
  const at = d.clock.now();
  const chat = await chatOf(d.sql, r.chat);
  const discord = discordOf(d);
  if (chat?.gone_at && chat.platform === "telegram") { await reconnectTopic(d, r, chat); return; }
  if (!chat || !chat.gone_at || chat.platform !== "discord") { await done(d.sql, r, at); return; }
  if (!discord) return;
  const f = await folders(d, chat);
  const archived = chat.state === "archived" || chat.state === "archiving";
  if (!("parent" in r.args)) { const belongs = archived ? f.archive : f.chats; await stepTo(d.sql, r, "making", { parent: belongs }); r.args.parent = belongs; }
  let ch: DiscordChannel | null | undefined;
  let there = false;
  let refused = false;
  try {
    // A channel this reconnect made is kept as soon as it is made, and one whose answer never came is looked for first,
    // so a later step that fails never makes a second channel (CH53).
    if (r.args.made) ch = await channelNow(discord, r.args.made);
    else if (r.args.unsure) ch = await madeBefore(d, discord, chat, r.args, tx => stepTo(tx, r, "making", r.args), r.id);
    if (!ch) {
      if (!r.args.creation) { r.args.creation = crypto.randomUUID(); await stepTo(d.sql, r, "making", { creation: r.args.creation }); }
      const make = async (into: string | null) => {
        await stepTo(d.sql, r, "making", { parent: into });
        // No permissions of its own, as a new chat's channel (CH02 IH26).
        try { return await discord.makeChannel({ name: chat.name, type: 0, ...(into ? { parent_id: into } : {}) }, chat.server!, r.args.creation); } catch (e) {
          if (!(e instanceof RateLimited) && !forGood(e)) await stepTo(d.sql, r, "making", { unsure: true, evidenceAt: new Date(at.getTime() + 30_000).toISOString() });
          throw e;
        }
      };
      // Into a category with room: a full one's successor, also for a channel's making (CH11 CH02).
      ch = archived ? await intoArchiveRoom(d, discord, chat, make) : await intoChats(d, discord, chat, make);
      await stepTo(d.sql, r, "made", { made: ch.id, unsure: false });
    }
    there = true;
    // A chat archived or reopened since the channel was made gets it where it belongs now, by the folders as they are
    // after the making, which may have made a deleted category again.
    const id = ch.id;
    const g = await folders(d, chat);
    if (archived && !g.archives.includes(ch.parent_id ?? "")) ch = await intoArchiveRoom(d, discord, chat, (room) => discord.modifyChannel(id, { parent: room }));
    else if (!archived && !(g.chatsAll.length ? g.chatsAll.includes(ch.parent_id ?? "") : !ch.parent_id)) ch = await intoChats(d, discord, chat, (room) => discord.modifyChannel(id, { parent: room }));
    if (archived) {
      await d.sql`update chats set archive_undo = case when ${r.args.undo_channel ?? null}::text = ${ch.id} then archive_undo else null end, archived_overwrites = '[]'::jsonb, archived_from = ${g.chats}, archived_in = ${ch.parent_id ?? null} where id = ${chat.id}`;
      await stepTo(d.sql, r, "made", { undo_channel: ch.id });
      await archivedUndo(d, discord, chat.id, chat.server!, ch, f.me);
    }
  } catch (e) {
    if (!forGood(e)) { if (!(e instanceof EvidenceWait)) logStep(d, e); return; }
    if (!(e instanceof ChannelHidden)) await checkAddedPerson(d.home, d.sql, d.machine, at);
    if (!ch || !there) {
      await d.sql.begin(async tx => {
        await done(tx, r, at);
        if (e instanceof RoomHidden && e.room === "chats") await sayGeneral({ ...d, sql: tx }, chat.person, "lineReconnectNoChats", { chat: chat.name, reason: said(e) });
        else await sayGeneral({ ...d, sql: tx }, chat.person, e instanceof RoomHidden ? "lineReconnectCategoryHidden" : e instanceof ChannelHidden ? "lineReconnectHidden" : "lineReconnectRefused", { chat: chat.name });
      });
      return;
    }
    // An open chat's channel outside its folder still works; only an archived one has protection to lack.
    refused = archived;
  }
  const made = ch!;
  await d.sql.begin(async (tx) => {
    await tx`update chats set place = ${made.id}, cursor = ${made.id}, channel_name = ${made.name}, gone_at = null, gone_asked = false where id = ${chat.id}`;
    if (refused) {
      await tx`update requests set args = args || ${JSON.stringify({ refusedParent: made.parent_id ?? null })}::text::jsonb
               where id = (select id from requests where chat = ${chat.id} and kind in ('archive', 'reopen') and state = 'done' order by id desc limit 1)`;
      await sayGeneral({ ...d, sql: tx }, chat.person, "lineReconnectUnprotected", { chat: chat.name });
    }
    await done(tx, r, at);
  });
  if (!refused) await say(d, chat.id, "lineReconnected", { chat: chat.name });
  if (!refused && r.from_chat !== null && r.from_chat !== chat.id) await say(d, r.from_chat, "lineReconnected", { chat: chat.name });
}

/** A new topic with the chat's name, bound to the same chat and agent; one that cannot be made ends the ask with its reason (CH53). */
async function reconnectTopic(d: LifeDeps, r: RequestRow, chat: ChatRow): Promise<void> {
  const telegram = telegramOf(d);
  if (!telegram) return;
  const made = await newTopic(d, telegram, chat);
  await d.sql.begin(async (tx) => {
    const t = { ...d, sql: tx };
    await done(tx, r, d.clock.now());
    if ("cause" in made) { await sayGeneral(t, chat.person, "lineReconnectNoChats", { chat: chat.name, reason: made.cause }); return; }
    await tx`update chats set place = ${made.place}, channel_name = ${chat.name}, gone_at = null, gone_asked = false where id = ${chat.id}`;
    for (const to of new Set([Number(chat.id), Number(whereTo(r))])) await say(t, to, "lineTopicReconnected", { chat: chat.name });
  });
}

// ---- Delete (CH21 CH23 to CH28, CH50, CH60) ----

/**
 * A delete after Approve: the chat takes no new work and every job it started stops first, a running harvest through
 * its signal, so it saves nothing (CH23); then the chat's machine erases its agent's saved conversation; then the
 * channel, the files and every row of the chat go, and its identity is kept so it is never used again (CH26).
 */
async function deleteMain(d: LifeDeps, r: RequestRow): Promise<void> {
  const at = d.clock.now();
  const chat = await chatOf(d.sql, r.chat);
  if (!chat) { await done(d.sql, r, at); return; }
  if (r.step === null) {
    await closeChat(d.sql, chat.id, "deleting", at, d.apps);
    await stepTo(d.sql, r, "stopping");
    return;
  }
  if (r.step === "stopping") {
    if ((await runningJobs(d.sql, chat.id)).length) return;
    await stepTo(d.sql, r, "session");
    return;
  }
  if (r.step === "session") {
    // The chat's machine, and each machine a worker of it ran on, erases what its engines kept there (CH23 WK27).
    const owing = [chat.machine, ...(await workersOwing(d.sql, chat.id)).filter((m) => m !== chat.machine)];
    const away = [];
    for (const m of owing) if (!(await inTouch(d.sql, m, d.machine, at))) away.push(line("partSessionOn", { machine: await machineShown(d.sql, m) }));
    if (away.length && await toldOnce(d.sql, r, "waits")) await sayGeneral(d, chat.person, "lineDeleteWaits", { name: chat.name, list: listed(away) });
    return;
  }
  const discord = discordOf(d);
  const blocked = [...((r.args.blocked as string[] | undefined) ?? [])];
  let left: string | null = null;
  // A chat being made whose channel's answer never came may have one: it is looked for as Retry would look (CH25 CH61).
  const unsure = !chat.place && (await d.sql`select 1 from chat_steps where chat = ${chat.id} and step = 'channel' and (state = 'unknown' or (result->>'unsure')::boolean)`).length > 0;
  if (chat.platform === "discord" && ((chat.place && !chat.gone_at) || unsure)) {
    if (!discord) return;
    try {
      const result = (await d.sql`select result from chat_steps where chat = ${chat.id} and step = 'channel'`)[0]?.result;
      const place = chat.place ?? (await madeBefore(d, discord, chat, result, async tx => {
        await tx`update chat_steps set result = ${result}, state = 'failed' where chat = ${chat.id} and step = 'channel'`;
      }, r.id))?.id;
      if (place) await discord.deleteChannel(place);
    } catch (e) {
      if (!forGood(e)) { if (!(e instanceof EvidenceWait)) logStep(d, e); return; }
      // Discord refusing for good, a channel the bot may not view among them, does not change by asking again: the
      // delete finishes, and its one line says the channel stays in Discord (CH25).
      const hidden = e instanceof ChannelHidden || (e instanceof PlatformError && e.code === 50001);
      left = chat.place;
      blocked.push(line("partChannelKept", { reason: hidden ? line("reasonDeleteHidden") : line("reasonDeleteRefused", { said: said(e) }) }));
    }
  }
  // A topic goes with its messages (CH25); what Telegram refuses for good is said once, as above.
  if (chat.platform === "telegram" && isTopic(chat.place) && !chat.gone_at) {
    const telegram = telegramOf(d);
    if (!telegram) return;
    try { await telegram.deleteTopic(chat.place); } catch (e) {
      if (!forGood(e)) { logStep(d, e); return; }
      blocked.push(line("partTopicKept", { said: said(e) }));
    }
  }
  // The chat's files in the Hub's home, and its turn folders in the work folder, which lies outside the home so an
  // engine may write there (EN29): each erased only with no link on the way to it.
  const files = join(d.home.files, String(chat.id));
  // Its voice notes and their words, kept in its person's own folder (VN31), go with it.
  for (const p of await voicePaths(d.sql, chat.id)) {
    const at = linkFree(d.home.root, p, "file");
    if (at === "ok") rmSync(p);
    else if (at === "refused") blocked.push(line("partBehindLink", { path: p }));
  }
  const ok = linkFree(d.home.root, files);
  if (ok === "ok") rmSync(files, { recursive: true, force: true });
  else if (ok === "refused") blocked.push(line("partBehindLink", { path: files }));
  const work = linkFree(dirname(d.turn.work), d.turn.work);
  if (work === "refused") blocked.push(line("partBehindLink", { path: d.turn.work }));
  // A turn folder that is a link goes as the link alone: the removal never enters it.
  else if (work === "ok") for (const name of readdirSync(d.turn.work)) if (name.startsWith(`${chat.id}-`)) rmSync(join(d.turn.work, name), { recursive: true, force: true });
  await eraseAndRecord(d.sql, chat, at, left);
  // The chat is gone, so its result goes to General (CH50).
  if (blocked.length) await sayGeneral(d, chat.person, "lineDeleteBlocked", { name: chat.name, parts: listed(blocked) });
  else await sayGeneral(d, chat.person, "lineDeleted", { name: chat.name });
}

/** Every row the Hub holds for a chat, in the order the store's references allow. */
export async function eraseChat(tx: SQL, chat: number): Promise<void> {
  const ids = (await tx`select id from messages where chat = ${chat}` as { id: number }[]).map((m) => Number(m.id));
  const some = [...ids, 0];
  // A lost message's warning goes with its file, while the file's ID still names it (VN18).
  const files = (await tx`select id from files where message in ${tx(some)} or missed_by in ${tx(some)} or went_with in ${tx(some)}` as { id: number }[]).map((f) => `file-${f.id}`);
  if (files.length) await tx`delete from warnings where kind = 'lost-message' and substring(key from '/lost-message:(file-[0-9]+)$') in ${tx(files)}`;
  // A voice note's transcription and a file the chat sent go with their files and posts (VN05 VN26).
  await tx`delete from voices where file in (select id from files where message in ${tx(some)} or missed_by in ${tx(some)} or went_with in ${tx(some)})
           or went_on in ${tx(some)} or went_with in ${tx(some)}`;
  await tx`delete from files where message in ${tx(some)} or missed_by in ${tx(some)} or went_with in ${tx(some)}`;
  // What the slots hold of it: its waits, its answers held for memory and its measurements (SL15 SL23 SL27).
  await tx`delete from slot_waits where chat = ${chat}`;
  await tx`delete from memory_holds where message in ${tx(some)}`;
  await tx`delete from memory_samples where chat = ${chat}`;
  await tx`delete from cards where chat = ${chat}`;
  await tx`delete from turn_records where chat = ${chat}`;
  await tx`delete from posts where chat = ${chat}`;
  await tx`delete from uploads where chat = ${chat}`;
  await tx`delete from questions where chat = ${chat}`;
  // The Show lines it asked for, and who pressed them (SE13).
  await tx`delete from secret_shows where chat = ${chat}`;
  await tx`delete from messages where chat = ${chat}`;
  await tx`delete from chat_steps where chat = ${chat}`;
  await tx`delete from jobs where chat = ${chat}`;
  // Its workers' records go with it, its councils' and their seats' too; their names stay given (WK27 WK04).
  await tx`delete from councils where chat = ${chat}`;
  await tx`delete from workers where chat = ${chat}`;
  await tx`delete from requests where chat = ${chat}`;
  await tx`delete from turns where chat = ${chat}`;
  await tx`delete from chats where id = ${chat}`;
}

/**
 * Checked as the store is loaded: a chat whose identity is a tombstone, as a restored backup could bring back, is
 * erased again, and no new chat is ever given a deleted chat's identity (CH26).
 */
export async function dropTombstoned(sql: SQL): Promise<void> {
  await sql.begin(async (tx) => {
    const back = await tx`select c.id from chats c join tombstones t on t.chat = c.id` as { id: number }[];
    for (const c of back) await eraseChat(tx, Number(c.id));
    await tx`select setval(pg_get_serial_sequence('chats', 'id'), greatest((select coalesce(max(id), 0) from chats), (select coalesce(max(chat), 0) from tombstones), 1))`;
  });
}

/**
 * One of the engine's saved conversations, erased by its driver in each of its homes on this machine, one per login
 * (LG01); what could not be erased is named, so the delete says it is not complete (CH23 CH25). A home is entered only
 * when no link lies on the way to it from the Hub's home.
 */
export async function eraseSession(home: Home, engine: Engine, session: string, execution?: { programs: Machine; clock: Clock; signal?: AbortSignal }): Promise<Line[]> {
  const root = join(home.engines, engine);
  const at = linkFree(home.root, root);
  if (at === "refused") return [line("partNotErased", { path: root })];
  // No engine home means this machine has no local session copy to erase.
  if (at === "absent") return [];
  const left: Line[] = [];
  for (const login of readdirSync(root)) {
    const h = join(root, login);
    const ok = linkFree(home.root, h);
    if (ok === "refused") left.push(line("partNotErased", { path: h }));
    else if (ok === "ok") {
      const run = execution ? async (args: string[]) => {
        const program = engineProgram(home, execution.programs, engine);
        if (!program || execution.signal?.aborted) return -1;
        const result = await runProgram([program, ...args], { cwd: h,
          env: { HOME: execution.programs.home, PATH: execution.programs.path, ...DRIVERS[engine].versionEnv(h) },
          clock: execution.clock, withinMs: 120_000, signal: execution.signal });
        return result?.code ?? -1;
      } : undefined;
      left.push(...await DRIVERS[engine].erase(h, session, run));
    }
  }
  return [...new Set(left)];
}

// ---- The chat's own machine: jobs, the agent and the session; compaction is compact.ts ----

/**
 * The machines that still owe the erasure of a chat's workers' conversations: each holding a worker of it not erased
 * there, whose conversation a turn or, for one cut off before its turn was written, its record alone names; never one
 * retired as gone, which took them, nor a worker that never ran (WK27 CH28 CT23). What a delete waits for, and what its
 * waiting line names, are both this.
 */
async function workersOwing(sql: SQL, chat: number): Promise<string[]> {
  return (await sql`select distinct machine from workers w where chat = ${chat} and erased is null and machine not in (select machine from in_touch where retired_gone_at is not null)
                    and (exists (select 1 from turns t where t.worker = w.id and t.session is not null)
                         or exists (select 1 from turn_records x where x.owner = 'worker' and x.chat = w.chat and x.machine = w.machine and x.session is not null))
                    order by machine` as { machine: string }[]).map((m) => m.machine);
}

export async function lifeMachine(d: LifeDeps, once: Once): Promise<void> {
  const at = () => d.clock.now();
  // A worker's report says it was stopped on the Board, so its chat gets no second line (WK33 X35).
  await stopAsked(d.sql, d.machine, at, async (j) => { if (j.stop_by === "board" && !(await d.sql`select 1 from workers where job = ${j.id}`).length) await say(d, j.chat, "lineJobStopped", { job: j.label }); },
    (work) => once(`stop:${crypto.randomUUID()}`, () => work));
  for (const chat of await d.sql`select * from chats where state = 'making' and machine = ${d.machine} order by id` as ChatRow[]) {
    const s = await nextStep(d.sql, chat.id);
    if (s?.step === "agent" && s.state === "todo") await agentStep(d, chat, s);
  }
  // Each worker's conversation, on the machine it ran on, before its records go with the chat (WK27 CH23): each turn's,
  // and each one only its worker's record holds, as one its Hub never finished writing as a turn.
  for (const r of await d.sql`select r.* from requests r where r.state = 'open' and r.kind = 'delete' and r.step = 'session'` as RequestRow[]) {
    for (const w of await d.sql`select id from workers where chat = ${r.chat} and machine = ${d.machine} and erased is null order by id` as { id: number }[]) {
      const sessions = await sessionsOf(d.sql, r.chat, { worker: w.id, machine: d.machine });
      await d.sql`update workers set erased = ${d.sql.array([...new Set((await Promise.all(sessions.map((x) => eraseSession(d.home, x.engine, x.session, { programs: d.turn.programs, clock: d.clock, signal: d.ending })))).flat())], "text")} where id = ${w.id}`;
    }
  }
  for (const r of await d.sql`select r.* from requests r join chats c on c.id = r.chat where r.state = 'open' and r.kind = 'delete' and r.step = 'session' and c.machine = ${d.machine}` as RequestRow[]) {
    // The chat's own once every worker's machine has erased its workers' conversations (WK27 CT23).
    if ((await workersOwing(d.sql, r.chat)).length) continue;
    // Every session the chat ever had: each turn keeps its own, a compacted or replaced one's too (CH23).
    const chat = (await chatOf(d.sql, r.chat))!;
    const sessions = await d.sql`select distinct engine, session from turns where chat = ${chat.id} and worker is null and session is not null` as { engine: Engine; session: string }[];
    const setup = setupOf(readSettings(d.home.settings).agents, chat);
    if (chat.session) sessions.push({ engine: (chat.engine ?? setup?.preset.engine ?? "claude-code") as Engine, session: chat.session });
    const workers = (await d.sql`select erased from workers where chat = ${chat.id}` as { erased: string[] | null }[]).flatMap((w) => w.erased ?? []);
    const blocked = [...new Set([...(await Promise.all(sessions.map((x) => eraseSession(d.home, x.engine, x.session, { programs: d.turn.programs, clock: d.clock, signal: d.ending })))).flat(), ...workers])];
    // An added machine's copies of the chat's files go here, before the delete counts as done (IH10 CH23).
    const copies = join(d.home.files, String(chat.id));
    const way = joinedTo(d.home) ? linkFree(d.home.root, copies) : "absent";
    if (way === "ok") rmSync(copies, { recursive: true, force: true });
    else if (way === "refused") blocked.push(line("partBehindLink", { path: copies }));
    await stepTo(d.sql, r, "erase", { blocked });
  }
}

// ---- The question kinds of page 204 ----

registerKind("retry", {
  ownTool: true, stays: true,
  async build(deps, p) {
    const chat = await chatOf(deps.sql, Number(p.chat));
    const s = chat ? await nextStep(deps.sql, chat.id) : null;
    if (!chat || !s) throw new Error("no failed step");
    return {
      shows: line("lineStepFailed", { chat: chat.name, step: stepWords(s.step, await machineShown(deps.sql, chat.machine), chat.platform), cause: s.cause ?? "" }),
      subject: { what: chat.name, chat: chat.id }, snapshot: `${s.step}:${s.state}`,
      buttons: [{ label: line("buttonRetry"), role: "approve" }],
    };
  },
  async current(deps, subject) {
    const s = await nextStep(deps.sql, Number(subject.chat));
    return s ? `${s.step}:${s.state}` : "done";
  },
  async run(deps, row) {
    const mine = await claim(deps.sql, row.id, "retry", deps.clock.now());
    if (mine) await request(deps.sql, { chat: Number(mine.subject!.chat), kind: "retry", person: Number(mine.person), at: deps.clock.now() });
  },
});

registerKind("channel-gone", {
  ownTool: true, stays: true,
  pendingStates: ["chosen"],
  async build(deps, p) {
    const chat = await chatOf(deps.sql, Number(p.chat));
    if (!chat) throw new Error("no chat");
    return {
      shows: line(chat.platform === "telegram" ? "lineTopicGone" : "lineChannelGone", { name: chat.name }), subject: { what: chat.name, chat: chat.id }, snapshot: String(chat.id),
      buttons: [{ label: line("buttonReconnect"), role: "choice" }, { label: line("buttonDelete"), role: "choice" }],
    };
  },
  current: (_deps, subject) => String(subject.chat),
});


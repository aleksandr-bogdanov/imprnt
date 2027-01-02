import type { SQL } from "bun";
import { readFileSync } from "node:fs";
import type { Clock } from "../clock.ts";
import { linkFree, type Home } from "../home.ts";
import type { Log } from "../log.ts";
import { allowed, readSettings } from "../settings/settings.ts";
import { raiseIn } from "../store/store.ts";
import { line, type LineKey } from "../text/catalog.ts";
import type { ChatApp, FileKind, Incoming, IncomingFile, Platform, Replied } from "./app.ts";
import { asJob } from "./jobs.ts";
import { isTopic } from "./telegram.ts";
import { entryChat, storeLine, toGeneral, type ChatRow } from "./posts.ts";
import { downloadFailed, fileCause, mediaArrived, rawCause, saveBytes, tooBig } from "../voice/media.ts";

// How a message gets in (MS01 MS02 MS03 MS04 MS26): stored before anything else happens, with its received stamp and
// the time the person sent it, once however often the platform sends it. A stranger's message reaches no chat.

export const PLATFORM_NAMES: Record<Platform, LineKey> = { discord: "platformDiscord", telegram: "platformTelegram" };
export const KIND_NAMES: Record<FileKind, LineKey> = { voice: "kindVoice", photo: "kindPhoto", file: "kindFile" };
export const AGENT_KINDS: Record<FileKind, LineKey> = { voice: "agentKindVoice", photo: "agentKindPhoto", file: "agentKindFile" };

export interface IntakeDeps { sql: SQL; clock: Clock; home: Home; machine: string; log: Log; apps: Partial<Record<Platform, ChatApp>> }

/**
 * Stores what one read brought, and the read's cursor, in one transaction, so the platform is told the messages were
 * taken (Telegram's next offset, Discord's next `after`) only once they are on disk (X14).
 */
export async function intake(deps: IntakeDeps, platform: Platform, read: { messages: Incoming[]; cursor: string | null }, chatId: number | null, readStarted?: Date): Promise<void> {
  const { sql } = deps;
  const at = deps.clock.now();
  const alarms: { account: string; name: string }[] = [];
  const taken = new Set<string>();
  await sql.begin(async (tx) => {
    for (const m of read.messages) {
      if (m.own) continue;
      const chats = await tx`select * from chats where platform = ${platform} and place = ${m.place}` as ChatRow[];
      const chat = chats[0];
      const person = await personOf(tx, platform, m.account);
      if (!person) {
        // A stranger: logged with everything the platform gave, kept out of every chat, and the household is told (MS02).
        await tx`insert into strangers (platform, account, place, at, text) values (${platform}, ${m.account}, ${m.place}, ${at}, ${m.text})`;
        deps.log.write("warning", "logStranger", { platform, place: chat?.name ?? m.place });
        alarms.push({ account: m.account, name: m.name || m.account });
        continue;
      }
      if (!chat && isTopic(m.place)) await noChatHere(tx, deps.apps[platform], person, m.place, at);
      if (!chat || (platform === "discord" && person !== Number(chat.person))) continue;
      // An edit is never followed: the chat keeps the first version (MS03).
      if (m.edit) { deps.log.write("debug", "logEdit", { chat: chat.name }); continue; }
      if (m.album && await joinAlbum(tx, deps.apps[platform], chat, m, at)) { taken.add(m.place); continue; }
      const made = await tx`insert into messages (chat, platform_id, person, kind, text, sent_at, reply_to, received_at)
                            values (${chat.id}, ${m.id}, ${person}, 'person', ${m.text}, ${m.sentAt}, ${m.replyTo}, ${at})
                            on conflict (chat, platform_id) do nothing returning id` as { id: number }[];
      if (!made.length) {
        // The original of an earlier reply, kept for that reply only, is no message sent twice.
        const kept = await tx`select kind from messages where chat = ${chat.id} and platform_id = ${m.id}` as { kind: string }[];
        if (kept[0]?.kind === "replied") continue;
        // The platform sent it twice: stored once, answered once, and the Board says so (MS01).
        deps.log.write("debug", "logEdit", { chat: chat.name });
        await raiseIn(tx, deps.machine, {
          kind: "message-twice", subject: `${platform}:${m.place}:${m.id}`,
          what: { key: "twiceWhat", slots: { platform: { key: PLATFORM_NAMES[platform] }, chat: chat.name } }, todo: { key: "twiceTodo" }, facts: [],
        }, at);
        continue;
      }
      if (m.album) await tx`update messages set album = ${m.album} where id = ${made[0]!.id}`;
      for (const f of m.files) await storeFile(tx, made[0]!.id, f, at, deps.apps[platform], chat);
      // An archived chat may remain writable after a Discord refusal; acknowledge its waiting message (CH15 CH18).
      if (chat.state === "archived") await storeLine(tx, deps.apps[platform], chat, "lineArchivedTelegram", {}, at, made[0]!.id);
      if (m.replied) await storeReplied(tx, deps.home, deps.apps[platform], platform, chat, m.replied, at);
      // A message from a Telegram topic shows it is there, whatever a post found before (CH37).
      await tx`update chats set last_message_at = ${at}, gone_at = case when platform = 'telegram' then null else gone_at end,
               gone_asked = gone_asked and platform <> 'telegram' where id = ${chat.id}`;
      taken.add(m.place);
    }
    if (chatId !== null) await tx`update chats set cursor = ${read.cursor}, read_at = ${readStarted ?? at} where id = ${chatId}`;
    else await tx`update bots set cursor = ${read.cursor}, read_at = ${at} where platform = ${platform}`;
    for (const a of alarms) await alarm(deps, tx, platform, a.account, a.name, at);
  });
  // Typing shows as soon as a message is in, while it may still wait for its files or for an earlier turn (MS29).
  for (const place of taken) void deps.apps[platform]?.typing(place);
}

/**
 * A message in a topic no chat holds, such as one made before the Hub followed topics, or one whose making got no answer:
 * nobody reads it there, so the person's General says so, once for the topic (CH61 X35).
 */
async function noChatHere(tx: SQL, app: ChatApp | undefined, person: number, place: string, at: Date): Promise<void> {
  const first = await tx`insert into told (cause, person, at) values (${`telegram-topic|${place}`}, ${person}, ${at}) on conflict do nothing returning person`;
  const general = first.length ? await entryChat(tx, person) : null;
  if (general) await storeLine(tx, app, general, "lineTopicNoChat", {}, at);
}

/** The household's person an account belongs to, or null for anyone else: for a message and for a press alike. */
export async function personOf(sql: SQL, platform: Platform, account: string): Promise<number | null> {
  const rows = await sql`select person from accounts where platform = ${platform} and account = ${account}` as { person: number }[];
  return rows[0] ? Number(rows[0].person) : null;
}

/**
 * A file of a message, stored with it before anything else (VN01); one over the platform's limit for a bot is never
 * fetched (VN17). One that came after its message's turn was taken (`late`, that message) goes with the person's next
 * message once it is saved, as any file that missed its message does (MS30).
 */
async function storeFile(tx: SQL, message: number, f: IncomingFile, at: Date, app: ChatApp | undefined, chat: ChatRow, late: number | null = null): Promise<void> {
  const made = await tx`insert into files (message, ref, origin, kind, name, size, next_try_at, told_missing, missed_by, came_at)
                        values (${message}, ${f.ref}, ${f.origin ?? null}, ${f.kind}, ${f.name}, ${f.size ?? null}, ${at}, ${late !== null}, ${late}, ${at}) returning id` as { id: number }[];
  if (app?.fetchLimit && f.size !== undefined && f.size > app.fetchLimit) await tooBig(tx, app, chat, made[0]!.id, f.kind, at);
}

/**
 * One photo of a Telegram album: the platform sends each as a message of its own with the album's id (Bot API: Message,
 * media_group_id, "the unique identifier inside this chat of a media message group this message belongs to"), and says
 * nothing of their coming in one read. The Hub keeps the album as the one message its first photo made, every photo in
 * it, its words those of whichever photo has them, and its turn waits until no photo has come for a while (VN22). A
 * photo that comes after the turn was taken goes with the person's next message as a late file. False when it is the
 * album's first photo.
 */
async function joinAlbum(tx: SQL, app: ChatApp | undefined, chat: ChatRow, m: Incoming, at: Date): Promise<boolean> {
  const first = (await tx`select id, text from messages where chat = ${chat.id} and album = ${m.album!} order by id limit 1` as { id: number; text: string }[])[0];
  if (!first) return false;
  // The album's message held against the turn's take while the photo joins it, or the photo is late.
  const open = (await tx`select id from messages where id = ${first.id} and not taken for update`).length > 0;
  const known = new Set((await tx`select ref from files where message = ${first.id}` as { ref: string }[]).map((r) => r.ref));
  for (const f of m.files) if (!known.has(f.ref)) await storeFile(tx, first.id, f, at, app, chat, open ? null : first.id);
  if (open && m.text && !first.text) await tx`update messages set text = ${m.text} where id = ${first.id}`;
  return true;
}

/**
 * The message a reply answers, as the platform handed it, kept with its files when the chat does not hold it already,
 * so the agent reads it whatever the history leaves out (MS31). A file the chat sent waits to be saved from the store
 * by the chat's file job, as a download does, so the agent reads it as any file. It is never answered itself, and a
 * stranger's message is never kept (MS02).
 */
async function storeReplied(tx: SQL, home: Home, app: ChatApp | undefined, platform: Platform, chat: ChatRow, r: Replied, at: Date): Promise<void> {
  const original = (await tx`select id, moved_at from messages where chat = ${chat.id} and platform_id = ${r.id}`)[0];
  if (original) {
    // Archival keeps the identity, not its words. Keep the platform's quotation for this reply;
    // the moved marker still excludes it from ordinary history and the missing answer stays archived.
    if (original.moved_at) {
      await tx`update messages set text = ${r.text} where id = ${original.id} and text = '' and outcome is distinct from 'withdrawn'`;
      // Intake runs on the main machine, which keeps the audio and words. Restore the words in the shared store
      // before the reply can start, so a turn on an added machine reads them too (MS31 VN02 VN31).
      const voices = await tx`select v.file, v.words_path from voices v join files f on f.id = v.file
        join messages m on m.id = f.message where f.message = ${original.id} and f.deleted_at is null
          and m.outcome is distinct from 'withdrawn' and v.state = 'done' and v.words is null and v.words_path is not null`;
      for (const v of voices) {
        if (linkFree(home.root, v.words_path, "file") === "refused") throw new Error(line("causeReadBehindLink", { path: v.words_path }));
        await tx`update voices set words = ${readFileSync(v.words_path, "utf8")} where file = ${v.file}`;
      }
    }
    return;
  }
  // A Show line holds a value a person asked to see: its history is kept by Show itself, and is never read by an agent (SE04 SE09).
  if ((await tx`select 1 from secret_shows where chat = ${chat.id} and platform_id = ${r.id}`).length) return;
  const post = (await tx`select p.text, p.delivered_at, u.id as upload, u.name, u.photo from posts p left join uploads u on u.id = p.upload
                         where p.chat = ${chat.id} and p.platform_id = ${r.id}` as { text: string; delivered_at: Date | null; upload: number | null; name: string; photo: boolean }[])[0];
  // A post of words only: the turn reads it from the posts.
  if (post && post.upload === null) return;
  const person = r.own || post ? null : await personOf(tx, platform, r.account);
  if (!r.own && !post && (!person || (platform === "discord" && person !== Number(chat.person)))) return;
  const made = await tx`insert into messages (chat, platform_id, person, kind, text, sent_at, received_at, outcome)
                        values (${chat.id}, ${r.id}, ${person ?? null}, 'replied', ${post ? post.text : r.text}, ${post ? post.delivered_at ?? at : r.sentAt}, ${at}, 'context') returning id` as { id: number }[];
  if (!post) { for (const f of r.files) await storeFile(tx, made[0]!.id, f, at, app, chat); return; }
  await tx`insert into files (message, ref, kind, name, upload, next_try_at, came_at)
           values (${made[0]!.id}, ${`upload-${post.upload}`}, ${post.photo ? "photo" : "file"}, ${post.name}, ${post.upload}, ${at}, ${at})`;
}

/** The alarm of a stranger: the Board's warning and one line in every person's General, the first time that account writes (MS02 X15 X40). */
async function alarm(deps: IntakeDeps, tx: SQL, platform: Platform, account: string, name: string, at: Date): Promise<void> {
  // Told once per account: the warning stays until a person marks it Seen, and another attempt adds no line.
  const made = await raiseIn(tx, deps.machine, {
    kind: "stranger", subject: `${platform}:${account}`,
    what: { key: "strangerWhat", slots: { platform: { key: PLATFORM_NAMES[platform] }, name } }, todo: { key: "strangerTodo" }, facts: [],
  }, at);
  if (!made) return;
  const people = await tx`select id from people order by id` as { id: number }[];
  for (const p of people) await toGeneral(tx, deps.apps, p.id, "lineStranger", { platform: line(PLATFORM_NAMES[platform]), name }, at);
}

/** A message of background work: answered after every person's message waiting in the chat (MS08). */
export async function storeBackground(sql: SQL, chat: number, text: string, at: Date): Promise<number> {
  const rows = await sql`insert into messages (chat, platform_id, kind, text, received_at) values (${chat}, ${`background-${crypto.randomUUID()}`}, 'background', ${text}, ${at}) returning id` as { id: number }[];
  return rows[0]!.id;
}

export interface FileDeps { sql: SQL; clock: Clock; log: Log; home: Home; machine: string; apps: Partial<Record<Platform, ChatApp>>; signal?: AbortSignal }

/** The files not saved yet whose next try is due, with what their lines and warnings name (MS30 VN16). */
export async function dueFiles(deps: FileDeps): Promise<any[]> {
  return await deps.sql`select f.*, m.chat, m.person, m.received_at, m.sent_at, c.platform, c.name as chat_name, p.name as person_name
                        from files f join messages m on m.id = f.message join chats c on c.id = m.chat left join people p on p.id = m.person
                        where f.saved_at is null and not f.too_big and f.next_try_at <= ${deps.clock.now()}
                          and (f.tries = 0 or ${allowed(deps.home.settings, "voiceNotes")}) order by f.id` as any[];
}

/**
 * Downloads one file and keeps it where page 203 says (VN31 VN32). The File wait decides only when its message goes on
 * (MS30); the download itself runs to its end, and one that fails is tried again with no end, at most one Retry wait
 * later (VN16), its address read again from its message where the platform signs addresses. A file that comes after its
 * message went on without it goes with the person's next message, and a line says so; its lost message ends (VN19).
 * The download is a job of its chat, so a chat archived or deleted stops it and waits for it, and a chat closed admits
 * none: a deleted chat's files never come back (CH23).
 */
export async function fetchFile(deps: FileDeps, f: any): Promise<void> {
  const { sql } = deps;
  const app = deps.apps[f.platform as Platform];
  if (!app) return;
  const stop = new AbortController();
  const signal = deps.signal ? AbortSignal.any([stop.signal, deps.signal]) : stop.signal;
  await asJob(sql, { chat: Number(f.chat), kind: "file", label: line("jobFile"), machine: deps.machine, at: deps.clock.now() }, stop, async () => {
    // A try that fails is stored with a fixed cause; its own words go to the log (X03 X18).
    const failed = async (e: unknown, stage: "download" | "save") => {
      deps.log.write("warning", "logFileFailed", { chat: f.chat_name, reason: rawCause(e) });
      await downloadFailed(sql, deps, readSettings(deps.home.settings).settings, f, fileCause(e, stage, f.platform), deps.clock.now());
    };
    let bytes: Uint8Array;
    try {
      // A file the chat sent, which a reply carries, is taken from the store as it was sent (MS31 VN26).
      bytes = f.upload !== null ? new Uint8Array((await sql`select bytes from uploads where id = ${f.upload}`)[0].bytes)
        : await app.download({ ref: f.ref, kind: f.kind, name: f.name, ...(f.origin ? { origin: f.origin } : {}) }, { signal, again: Number(f.tries) > 0 });
    } catch (e) {
      if (!signal.aborted) await failed(e, "download");
      return;
    }
    // Asked to stop while it downloaded: nothing is saved.
    if (signal.aborted) return;
    let path: string;
    // A save that fails is a failed try like a failed download: tried again, and lost past the window (VN01 VN16).
    try { path = saveBytes(deps.home, f, bytes); } catch (e) { await failed(e, "save"); return; }
    const at = deps.clock.now();
    await sql.begin(async (tx) => {
      // Whether its message went on without it is read now, with the save: it may have while the download ran.
      const now = await tx`update files set path = ${path}, saved_at = ${at}, tries = tries + 1 where id = ${f.id} returning told_missing` as { told_missing: boolean }[];
      // A voice note waits for its words from here (VN02 VN05).
      if (f.kind === "voice") await tx`insert into voices (file, next_try_at) values (${f.id}, ${at}) on conflict (file) do nothing`;
      await mediaArrived(tx, deps.machine, f.id, at);
      const chat = (await tx`select * from chats where id = ${f.chat}` as ChatRow[])[0]!;
      // A chat on an added machine is told once its copy is there (IH10).
      if (now[0]?.told_missing && chat.machine === deps.machine) await storeLine(tx, app, chat, "lineFileArrived", { kind: line(KIND_NAMES[f.kind as FileKind]) }, at);
    });
  }, () => deps.clock.now());
}

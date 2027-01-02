import { blocks } from "./split.ts";
import { forGood, HUB_LINES, LIMITS, PlatformError, type Button, type ChatApp, type Done, type Incoming, type IncomingFile, type Missing, type Posted, type Press, type Read, type Replied, type Shape, type TopicChange, type Upload } from "./app.ts";

// Telegram through the Bot API: `getUpdates` with a timeout waits on the platform for the next message, so a message
// arrives as soon as it is sent and no connection stays open between reads (MS29). One stream holds every chat of the
// bot; an update is confirmed by the next call's offset, which the Hub passes only once the messages are stored.

/**
 * A topic of a person's private chat with the bot is a place of its own, `<chat id>:<thread id>`; everywhere else a place
 * is the chat's id alone. Only this file takes one apart.
 */
export const isTopic = (place: string | null): boolean => !!place?.includes(":");
/** The chat a place is in: a topic's, or itself. */
export const chatOfTopic = (place: string): string => place.split(":")[0]!;
/** Where a send goes: the chat, and its topic when the place is one (Bot API: message_thread_id of sendMessage). */
const target = (place: string) => ({ chat_id: chatOfTopic(place), ...(isTopic(place) ? { message_thread_id: Number(place.split(":")[1]) } : {}) });
/** A message's place. In a group a thread id also marks a chain of replies, so only a private chat's topic is a place. */
const placeOf = (m: any): string => m.chat.type === "private" && m.is_topic_message === true ? `${m.chat.id}:${m.message_thread_id}` : String(m.chat.id);

/**
 * A post to a topic that is not there any more. The docs give no words for it; these are the Bot API server's own, in
 * its public source (tdlib/telegram-bot-api, Client.cpp: TdOnCheckForumTopicCallback).
 */
const TOPIC_GONE = /message thread not found/i;

export class Telegram implements ChatApp {
  readonly platform = "telegram" as const;
  readonly limit = LIMITS.telegram.text;
  /** "Bots can download files of up to 20MB in size" (Bot API: getFile). */
  readonly fetchLimit = 20 * 1024 * 1024;
  /** The token as the store holds it now, read at each call, so a token changed on the Board is used next (SE14). */
  constructor(readonly api: string, private readonly held: string | (() => string)) {}
  private get token(): string { return typeof this.held === "string" ? this.held : this.held(); }

  /**
   * Telegram's address holds the token, so no error the Hub keeps or shows may carry it (X27): the token taken out is
   * the one that request was sent with, which a change on the Board meanwhile does not alter.
   */
  private hide(e: unknown, token: string): Error {
    if (e instanceof PlatformError) return e;
    return new PlatformError(0, token ? String((e as Error)?.message ?? e).replaceAll(token, "[token]") : String((e as Error)?.message ?? e));
  }

  private async call(method: string, body: Record<string, unknown> | FormData = {}, signal?: AbortSignal): Promise<any> {
    let r: Response;
    const form = body instanceof FormData;
    const token = this.token;
    try {
      r = await fetch(`${this.api}/bot${token}/${method}`, {
        method: "POST", ...(form ? {} : { headers: { "Content-Type": "application/json" } }), body: form ? body : JSON.stringify(body), ...(signal ? { signal } : {}),
      });
    } catch (e) { throw this.hide(e, token); }
    let json: any;
    try { json = await r.json(); } catch { throw new PlatformError(r.status, r.statusText); }
    if (!json?.ok) throw new PlatformError(Number(json?.error_code ?? r.status), String(json?.description ?? r.statusText));
    return json.result;
  }

  async read(_place: string | null, cursor: string | null, opts: { waitSeconds?: number; signal?: AbortSignal } = {}): Promise<Read> {
    const updates = await this.call("getUpdates", {
      timeout: opts.waitSeconds ?? 0, allowed_updates: ["message", "edited_message", "callback_query"], ...(cursor ? { offset: Number(cursor) } : {}),
    }, opts.signal) as any[];
    const messages: Incoming[] = [];
    const presses: Press[] = [];
    const topics: TopicChange[] = [];
    let next = cursor;
    for (const u of updates) {
      next = String(Number(u.update_id) + 1);
      const m = u.message ?? u.edited_message;
      // A topic made or renamed comes as a service message, which holds no words (Bot API: ForumTopicCreated,
      // ForumTopicEdited, whose name is there only when it changed); the bot's own are no change a person made, nor is a topic
      // nobody named (ForumTopicCreated: is_name_implicit), which Telegram opens by itself.
      const change = m && isTopic(placeOf(m)) ? m.forum_topic_created ?? m.forum_topic_edited : undefined;
      if (change) { if (change.name && change.is_name_implicit !== true && m.from?.is_bot !== true) topics.push({ place: placeOf(m), account: String(m.from?.id ?? ""), name: String(change.name) }); }
      else if (m) messages.push(toIncoming(m, !!u.edited_message, this.botId()));
      // A button press: a callback query with the button's data, from the person who pressed (Bot API: CallbackQuery).
      const q = u.callback_query;
      if (q && typeof q.data === "string" && q.message) {
        presses.push({ id: String(q.id), place: placeOf(q.message), message: String(q.message.message_id), account: String(q.from?.id ?? ""), data: q.data });
      }
    }
    return { messages, presses, topics, cursor: next };
  }

  /** The bot's own id, the number its token starts with (Bot API: authorizing your bot). */
  private botId(): string { return this.token.split(":")[0]!; }

  /**
   * A text, sent plain. An agent's words go with their quotes and code blocks as Telegram's own entities, given in
   * place of a parse mode so nothing in the text needs escaping (Bot API: sendMessage, MessageEntity).
   */
  async post(place: string, text: string, opts: Shape = {}): Promise<Posted> {
    return await this.sent(() => this.call("sendMessage", { ...target(place), ...shaped(text, opts), link_preview_options: { is_disabled: true }, ...(opts.silent ? { disable_notification: true } : {}) }));
  }

  /**
   * editMessageText with its keyboard; none removes the buttons (Bot API: updating messages). An edit that changes
   * nothing is no failure; Telegram's words for it ("message is not modified") are not in its docs and unverified here.
   */
  async edit(place: string, id: string, text: string, opts: Shape = {}): Promise<Posted> {
    const r = await this.sent(() => this.call("editMessageText", { chat_id: chatOfTopic(place), message_id: Number(id), ...shaped(text, opts), reply_markup: keyboard(opts.buttons ?? []), link_preview_options: { is_disabled: true } }));
    if (r.ok || /message is not modified/i.test(r.cause)) return { ok: true, id };
    // A topic deleted by hand takes its messages with it, so an edit still waiting when its chat is reconnected has
    // nothing left to change; the words are the API server's own (Client.cpp: TdOnCheckMessageCallback).
    return isTopic(place) && /message to edit not found/i.test(r.cause) ? { ...r, gone: true } : r;
  }

  async pin(place: string, id: string): Promise<void> { await this.call("pinChatMessage", { chat_id: chatOfTopic(place), message_id: Number(id), disable_notification: true }).catch(() => {}); }

  async remove(place: string, id: string): Promise<Done> {
    // A message already gone is gone; Telegram's words for it ("message to delete not found") are unverified here.
    try { await this.call("deleteMessage", { chat_id: chatOfTopic(place), message_id: Number(id) }); return "done"; } catch (e) {
      return e instanceof PlatformError && /message to delete not found/i.test(e.said) ? "done" : forGood(e) ? "refused" : "failed";
    }
  }

  /** The bot puts no reaction here. */
  async unreact(): Promise<Done> { return "refused"; }

  /** answerCallbackQuery: with a text, a notification only the person who pressed sees (Bot API: answerCallbackQuery). */
  async answerPress(press: Press, note?: string): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: press.id, ...(note === undefined ? {} : { text: note }) }).catch(() => {});
  }

  /** A file of the Hub's own, a text too long to post, sent as any file a chat sends. */
  async postFile(place: string, name: string, text: string, line: string): Promise<Posted> {
    return await this.postUpload(place, { name, bytes: new TextEncoder().encode(text), photo: false }, line);
  }

  /** A file a chat sends: a picture through sendPhoto, anything else through sendDocument, multipart (Bot API: sending files). */
  async postUpload(place: string, file: Upload, caption: string): Promise<Posted> {
    const form = new FormData();
    for (const [k, v] of Object.entries(target(place))) form.set(k, String(v));
    if (caption) form.set("caption", caption);
    form.set(file.photo ? "photo" : "document", new File([file.bytes], file.name));
    return await this.sent(() => this.call(file.photo ? "sendPhoto" : "sendDocument", form));
  }

  private async sent(send: () => Promise<any>): Promise<Posted> {
    try {
      const m = await send();
      return { ok: true, id: String(m.message_id) };
    } catch (e) {
      // A post whose connection broke may have reached Telegram.
      if (e instanceof PlatformError) return { ok: false, cause: e.status ? `${e.status} ${e.said}` : e.said, unsure: e.status === 0 || e.status >= 500, ...(TOPIC_GONE.test(e.said) ? { placeGone: true } : {}) };
      return { ok: false, cause: this.hide(e, this.token).message, unsure: true };
    }
  }

  async typing(place: string): Promise<void> {
    await this.call("sendChatAction", { ...target(place), action: "typing" }).catch(() => {});
  }

  async download(file: IncomingFile, opts: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
    const signal = opts.signal;
    const f = await this.call("getFile", { file_id: file.ref }, signal);
    const token = this.token;
    // The file's address holds the token too: whatever fails on the way, its body included, has it taken out.
    try {
      const r = await fetch(`${this.api}/file/bot${token}/${f.file_path}`, signal ? { signal } : {});
      if (!r.ok) throw new PlatformError(r.status, await r.text());
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) { throw this.hide(e, token); }
  }

  /**
   * What the bot lacks in each group; a private chat with a person needs nothing. It gets every message of a group as
   * one of its administrators or with privacy mode off (Bot FAQ: what messages will my bot get). It writes there as an
   * administrator; as a member only where the group's defaults grant sending messages and documents, which long answers
   * go as; as a restricted member only while it is still one and has both grants (Bot API: ChatMember,
   * ChatPermissions, whose optional fields are grants only when true). A lookup that fails throws: the check then
   * keeps what it knew, never takes it for a pass.
   */
  async missingRights(places: string[]): Promise<Missing[]> {
    const me = await this.call("getMe");
    const out: Missing[] = [];
    for (const place of places) {
      if (!place.startsWith("-")) continue;
      try {
      const member = await this.call("getChatMember", { chat_id: place, user_id: me.id });
      const status = String(member?.status ?? "left");
      const admin = status === "creator" || status === "administrator";
      const rights: Missing["rights"] = [];
      if (!admin && me.can_read_all_group_messages !== true) rights.push("readAll");
      let grants: { can_send_messages?: unknown; can_send_documents?: unknown } | null = null;
      if (status === "member") grants = (await this.call("getChat", { chat_id: place }))?.permissions ?? {};
      if (status === "restricted") grants = member.is_member === true ? member : {};
      if (!admin && grants?.can_send_messages !== true) rights.push("send");
      if (!admin && grants?.can_send_documents !== true) rights.push("documents");
      if (rights.length) out.push({ place, rights });
      } catch { out.push({ place, rights: [], unknown: true }); }
    }
    return out;
  }

  /**
   * Whether the bot has topics on in private chats (Bot API: getMe, has_topics_enabled), asked each time, so a change in
   * BotFather counts at once.
   */
  async topicsOn(): Promise<boolean> { return (await this.call("getMe", {}, AbortSignal.timeout(10_000))).has_topics_enabled === true; }

  /** Makes a topic in a person's private chat with the bot, and gives its place (Bot API: createForumTopic). */
  async makeTopic(chat: string, name: string): Promise<string> {
    return `${chat}:${(await this.call("createForumTopic", { chat_id: chat, name })).message_thread_id}`;
  }

  async renameTopic(place: string, name: string): Promise<void> { await this.call("editForumTopic", { ...target(place), name }); }

  /** Deletes a topic "along with all its messages" (Bot API: deleteForumTopic). */
  async deleteTopic(place: string): Promise<void> { await this.call("deleteForumTopic", target(place)); }

  async me(): Promise<{ id: string } | null> {
    try { return { id: String((await this.call("getMe")).id) }; } catch (e) { if (e instanceof PlatformError && e.status === 401) return null; throw e; }
  }

  async profileName(account: string): Promise<string | null> {
    try {
      const c = await this.call("getChat", { chat_id: account });
      return [c.first_name, c.last_name].filter(Boolean).join(" ") || c.username || null;
    } catch { return null; }
  }

  hubLine(text: string, lead?: string): string { return HUB_LINES.telegram(text, lead); }
}

/** Buttons as one row of an inline keyboard, each with its callback data (Bot API: InlineKeyboardMarkup). */
const keyboard = (buttons: Button[]) => ({ inline_keyboard: buttons.length ? [buttons.filter((b) => !b.box).map((b) => ({ text: b.label, callback_data: b.id }))] : [] });

/**
 * A text with its entities, given in place of a parse mode so nothing needs escaping (Bot API: MessageEntity): an
 * agent's quotes and code blocks; a card in italics, Telegram having no grey, its lead in bold (PC26); folded details
 * as an expandable blockquote, closed until tapped (X24); the buttons as an inline keyboard. A part that is only marks
 * goes as written, because Telegram takes no empty text.
 */
export function shaped(text: string, opts: Shape): { text: string; entities?: unknown[]; reply_markup?: unknown } {
  const formatted = opts.formatted ? entitiesOf(text) : null;
  const base = formatted && formatted.text.trim() ? formatted : { text, entities: [] as { type: string; offset: number; length: number }[] };
  const entities: { type: string; offset: number; length: number }[] = [];
  let out = base.text;
  let shift = 0;
  if (opts.lead) { out = `${opts.lead} ${out}`; shift = opts.lead.length + 1; entities.push({ type: "bold", offset: 0, length: opts.lead.length }); }
  entities.push(...base.entities.map((e) => ({ ...e, offset: e.offset + shift })));
  if (opts.card) entities.unshift({ type: "italic", offset: 0, length: out.length });
  if (opts.folded) { entities.push({ type: "expandable_blockquote", offset: out.length + 1, length: opts.folded.length }); out = `${out}\n${opts.folded}`; }
  if (opts.quoted) { entities.push({ type: "expandable_blockquote", offset: out.length + 1, length: opts.quoted.length }); out = `${out}\n${opts.quoted}`; }
  return { text: out, ...(entities.length ? { entities } : {}), ...(opts.buttons?.length ? { reply_markup: keyboard(opts.buttons) } : {}) };
}

/** Every file a message holds: each kind of file the Bot API's Message carries, a sticker among them (MS26). */
function filesOf(m: any): IncomingFile[] {
  const files: IncomingFile[] = [];
  // Available paid photos and videos have the same file objects as ordinary media (Bot API: PaidMedia).
  for (const [i, media] of (m.paid_media?.paid_media ?? []).entries()) {
    if (media.type === "photo" || media.type === "video") files.push(...filesOf({ ...media, message_id: `${m.message_id}-${i}` }));
  }
  const largest = Array.isArray(m.photo) && m.photo.length ? m.photo.reduce((a: any, b: any) => ((b.file_size ?? b.width ?? 0) > (a.file_size ?? a.width ?? 0) ? b : a)) : null;
  const size = (f: any) => (typeof f?.file_size === "number" ? { size: f.file_size } : {});
  if (largest) files.push({ ref: largest.file_id, kind: "photo", name: `photo-${m.message_id}.jpg`, ...size(largest) });
  // A voice note recorded in the app is its own field, `voice`; an audio file sent as a file is `audio` or `document`
  // (Bot API: Message.voice, Voice, Audio), and only a voice note is transcribed (VN30).
  if (m.voice) files.push({ ref: m.voice.file_id, kind: "voice", name: `voice-${m.message_id}.ogg`, ...size(m.voice) });
  // A live photo's still is in `photo` too; its video is `live_photo`'s own file (Bot API: Message.live_photo, LivePhoto).
  for (const k of ["document", "audio", "video", "video_note", "animation", "sticker", "live_photo"]) {
    const f = m[k];
    const ending = k === "sticker" ? (f?.is_video ? ".webm" : f?.is_animated ? ".tgs" : ".webp") : k === "live_photo" ? ".mp4" : "";
    if (f) files.push({ ref: f.file_id, kind: "file", name: String(f.file_name ?? `${k}-${m.message_id}${ending}`), ...size(f) });
  }
  return files;
}

function toIncoming(m: any, edit: boolean, me: string): Incoming {
  // The original of a reply comes whole with it (Bot API: Message.reply_to_message). A topic's opening message holds
  // no words, so a message that names it answers nothing.
  const r = m.reply_to_message?.forum_topic_created ? undefined : m.reply_to_message;
  const replied: Replied | null = r ? {
    id: String(r.message_id), account: String(r.from?.id ?? ""), own: String(r.from?.id ?? "") === me, text: String(r.text ?? r.caption ?? ""),
    sentAt: new Date(Number(r.date ?? 0) * 1000), files: filesOf(r),
  } : null;
  return {
    id: String(m.message_id), place: placeOf(m), account: String(m.from?.id ?? ""), name: [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || String(m.from?.username ?? ""), own: m.from?.is_bot === true,
    text: String(m.text ?? m.caption ?? ""), sentAt: new Date(Number(m.date) * 1000),
    replyTo: r ? String(r.message_id) : null, replied, files: filesOf(m), edit,
    // An album's photos come as separate messages with one media_group_id (Bot API: Message.media_group_id).
    ...(m.media_group_id ? { album: String(m.media_group_id) } : {}),
  };
}

/** Bold, a link with its words, and inline code, each closed within its line. */
const INLINE = /`([^`]+)`|\*\*(?=\S)(.+?)(?<=\S)\*\*|\[([^\][]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g;
type Entity = { type: string; offset: number; length: number; language?: string; url?: string };
function inline(words: string): { text: string; entities: Entity[] } {
  let text = "", last = 0;
  const entities: Entity[] = [];
  for (const m of words.matchAll(INLINE)) {
    text += words.slice(last, m.index);
    last = m.index + m[0].length;
    const offset = text.length;
    if (m[1] !== undefined) { text += m[1]; entities.push({ type: "code", offset, length: m[1].length }); continue; }
    const inner = inline(m[2] ?? m[3]!);
    text += inner.text;
    // Code inside bold or a link is shown as plain words: Telegram takes no code within another mark.
    entities.push({ type: m[2] !== undefined ? "bold" : "text_link", offset, length: inner.text.length, ...(m[4] ? { url: m[4] } : {}) },
      ...inner.entities.filter((e) => e.type !== "code").map((e) => ({ ...e, offset: offset + e.offset })));
  }
  return { text: text + words.slice(last), entities };
}

/**
 * An agent's markdown as Telegram shows it, read by the one block parser splitting uses: a fenced code block becomes a `pre` entity with its language, the lines of a
 *quote a `blockquote`, and bold, links and inline code within a line as their own, their marks taken off; the rest stays as written. Offsets count UTF-16 units, as a
 * JavaScript string does (Bot API: MessageEntity).
 */
export function entitiesOf(markdown: string): { text: string; entities: Entity[] } {
  const out: string[] = [];
  const entities: Entity[] = [];
  let at = 0;
  const push = (words: string) => {
    const { text, entities: own } = inline(words);
    entities.push(...own.map((e) => ({ ...e, offset: at + e.offset })));
    out.push(text); at += text.length + 1;
  };
  const plain = (text: string) => { out.push(text); at += text.length + 1; };
  const block = (type: string, body: string[], language?: string) => {
    const start = at;
    for (const l of body) type === "pre" ? plain(l) : push(l);
    const length = at - start - 1;
    if (length) entities.push({ type, offset: start, length, ...(language ? { language } : {}) });
  };
  for (const b of blocks(markdown)) {
    if (b.kind === "code") block("pre", b.lines, b.info || undefined);
    else if (b.kind === "quote") block("blockquote", b.lines.map((l) => l.replace(/^\s*>\s?/, "")));
    else for (const l of b.lines) push(l);
  }
  return { text: out.join("\n"), entities };
}

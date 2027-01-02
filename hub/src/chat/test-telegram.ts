// Test-only: a fake Telegram Bot API, a Bun.serve on 127.0.0.1 with a random port, speaking only the methods the Hub's
// adapter calls, in the Bot API's own JSON shapes (core.telegram.org/bots/api). `getUpdates` holds its request until an
// update comes or its timeout passes, as the platform does; an update is confirmed by a later call's offset.

/**
 * What a person sends: `bytes` are the file's own (a real voice note's audio), `size` what the platform says of its size,
 * `audio` an audio file sent as a file, `album` a media group, as Telegram sends each photo of an album.
 */
export interface Say { photo?: boolean; voice?: boolean; document?: string; audio?: string; sticker?: boolean; live?: boolean; replyTo?: number; at?: Date; failFile?: number; bytes?: Uint8Array; size?: number; album?: string; /** A chain of replies in a group: a thread id with no topic (Bot API: message_thread_id, is_topic_message). */ thread?: number }

export interface TgUpdate { update_id: number; message?: any; edited_message?: any; callback_query?: any }
export interface Seen { method: string; body: any; at: number }

export class FakeTelegram {
  readonly token = "424242:telegram-test-token";
  readonly bot = { id: 424242, is_bot: true, first_name: "Hub", username: "lind_hub_bot", can_read_all_group_messages: false, has_topics_enabled: false };
  /** The topics of private chats, each by its place, "<chat>:<thread>", with its name (Bot API: createForumTopic). */
  topics = new Map<string, string>();
  /** The next topic is made, but its answer is lost on the way. */
  loseTopicAnswer = false;
  users = new Map<number, { id: number; is_bot: false; first_name: string; last_name?: string }>();
  updates: TgUpdate[] = [];
  /** Every message people wrote, kept after its update is confirmed, as the chat keeps it. */
  written: any[] = [];
  /** Every message the bot sent, by chat: a document as its file name and text, with its caption as the text. */
  sent: { chat: string; text: string; message_id: number; entities?: any[]; document?: { name: string; text: string; bytes?: Uint8Array }; photo?: { name: string }; reply_markup?: any; at?: number }[] = [];
  /** Each edit of a bot's message, in order. */
  edits: { chat: string; message_id: number; text: string; reply_markup?: any }[] = [];
  /** Each answerCallbackQuery, by the query's id: the note the person who pressed saw, if any. */
  answers = new Map<string, { text?: string }>();
  /**
   * What a person sees of typing in each chat, in the order it happened: shown for 5 seconds from each sendChatAction,
   * and cleared when a message from the bot arrives (Bot API: sendChatAction).
   */
  typingSeen: { chat: string; at: number; kind: "typing" | "message" }[] = [];
  /** The platform's clock, for what it records; a test hands it the Hub's pinned clock. */
  now: () => Date = () => new Date();
  private nextQuery = 1;
  requests: Seen[] = [];
  files = new Map<string, { bytes: Uint8Array; fail: number }>();
  /** The bot's own member record in each group: its status, and a restricted member's rights. */
  members = new Map<string, string | Record<string, unknown>>();
  /** Each group's default rights for its members (ChatFullInfo.permissions). */
  groupRights = new Map<string, Record<string, boolean>>();
  failing: { code: number; times: number } | null = null;
  /** Methods that answer 502 until taken out again. */
  failMethods = new Set<string>();
  failPlaces = new Set<string>();
  onPost: ((chat: string, text: string) => Promise<void> | void) | null = null;
  /** The longest a getUpdates request is held here, so a test never waits the whole timeout it asked for. */
  holdMs = 30_000;
  private nextUpdate = 1;
  private nextMessage = 1;
  private waiting: (() => void)[] = [];
  /** How many getUpdates requests are being held now, waiting for an update. */
  parked = 0;
  /** The newest update id handed out. */
  served = 0;
  private server: ReturnType<typeof Bun.serve>;

  constructor() {
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => this.handle(r), idleTimeout: 0 });
  }

  get url(): string { return `http://127.0.0.1:${this.server.port}`; }
  stop(): void { for (const w of this.waiting.splice(0)) w(); this.server.stop(true); }

  person(id: number, first: string, last?: string): void { this.users.set(id, { id, is_bot: false, first_name: first, ...(last ? { last_name: last } : {}) }); }

  private push(u: Omit<TgUpdate, "update_id">): TgUpdate {
    const full = { update_id: this.nextUpdate++, ...u };
    this.updates.push(full);
    for (const w of this.waiting.splice(0)) w();
    return full;
  }

  /** A person writes in a chat (their private chat with the bot when `chat` is their own id). */
  say(chat: number | string, from: number, text: string, opts: Say = {}): any {
    const message = this.write(chat, from, text, opts);
    this.push({ message });
    return message;
  }

  /** A message written in a chat that the Hub never got as an update: one older than anything it read. */
  old(chat: number, from: number, text: string, opts: { photo?: boolean; at?: Date } = {}): any { return this.write(chat, from, text, opts); }

  /** A person, or the bot itself, makes or renames a topic: a service message in it, the bot's own handed out too. */
  topic(chat: number, from: number, name: string, renames?: string, implicit = false): string {
    const place = renames ?? `${chat}:${this.nextMessage}`;
    this.topics.set(place, name);
    const message = { message_id: this.nextMessage++, from: from === this.bot.id ? this.bot : this.users.get(from), ...this.at(place), date: Math.floor(Date.now() / 1000),
      ...(renames ? { forum_topic_edited: { name } } : { forum_topic_created: { name, icon_color: 7322096, ...(implicit ? { is_name_implicit: true } : {}) } }) };
    this.push({ message });
    return place;
  }

  /** The chat and the topic a message of a place carries. */
  private at(place: number | string): { chat: { id: number; type: string }; message_thread_id?: number; is_topic_message?: true } {
    const [chat, thread] = String(place).split(":");
    return { chat: { id: Number(chat), type: Number(chat) > 0 ? "private" : "group" }, ...(thread ? { message_thread_id: Number(thread), is_topic_message: true as const } : {}) };
  }

  private write(place: number | string, from: number, text: string, opts: Say): any {
    const chat = Number(String(place).split(":")[0]);
    const u = this.users.get(from) ?? { id: from, is_bot: false, first_name: `user${from}` };
    const message: any = {
      message_id: this.nextMessage++, from: u, ...this.at(place), ...(opts.thread ? { message_thread_id: opts.thread } : {}),
      date: Math.floor((opts.at ?? new Date()).getTime() / 1000),
    };
    const file = (prefix: string) => { const id = `${prefix}-${message.message_id}`; this.files.set(id, { bytes: opts.bytes ?? new TextEncoder().encode(`bytes of ${id}`), fail: opts.failFile ?? 0 }); return id; };
    const size = opts.size !== undefined ? { file_size: opts.size } : {};
    if (opts.photo) message.photo = [{ file_id: file("small"), file_unique_id: "s", width: 90, height: 90, file_size: 10 }, { file_id: file("photo"), file_unique_id: "p", width: 1280, height: 960, file_size: 900, ...size }];
    if (opts.album) message.media_group_id = opts.album;
    if (opts.voice) message.voice = { file_id: file("voice"), file_unique_id: "v", duration: 3, mime_type: "audio/ogg", ...size };
    if (opts.audio) message.audio = { file_id: file("audio"), file_unique_id: "a", duration: 3, file_name: opts.audio, mime_type: "audio/mpeg", ...size };
    if (opts.document) message.document = { file_id: file("doc"), file_unique_id: "d", file_name: opts.document, mime_type: "application/pdf", ...size };
    if (opts.sticker) message.sticker = { file_id: file("sticker"), file_unique_id: "k", type: "regular", width: 512, height: 512, is_animated: false, is_video: false, emoji: "🙂" };
    // A live photo: its video in live_photo, its still in photo as well, for clients that know no live photo (Bot API: Message.live_photo).
    if (opts.live) {
      const still = [{ file_id: file("still"), file_unique_id: "t", width: 1280, height: 960, file_size: 800 }];
      message.live_photo = { photo: still, file_id: file("live"), file_unique_id: "l", width: 1280, height: 960, duration: 2, mime_type: "video/mp4" };
      message.photo = still;
    }
    if (opts.photo || opts.voice || opts.document || opts.live || opts.audio) { if (text) message.caption = text; } else if (!opts.sticker) message.text = text;
    if (opts.replyTo !== undefined) {
      const replied = this.written.find((m) => m.message_id === opts.replyTo && m.chat.id === chat)
        ?? this.sent.filter((s) => s.chat === String(place) && s.message_id === opts.replyTo).map((s) => ({ message_id: s.message_id, from: this.bot, chat: { id: chat }, text: s.text }))[0];
      message.reply_to_message = replied;
    }
    this.written.push(message);
    return message;
  }

  /**
   * A person presses a button under a bot's message: a callback query with the button's data, in the update stream,
   * kept there until the bot confirms it as any update (Bot API: CallbackQuery, getUpdates).
   */
  press(chat: number | string, messageId: number, from: number, data: string): string {
    const m = this.sent.find((x) => x.chat === String(chat) && x.message_id === messageId)!;
    const u = this.users.get(from) ?? { id: from, is_bot: false, first_name: `user${from}` };
    const id = `query-${this.nextQuery++}`;
    this.push({ callback_query: { id, from: u, chat_instance: "1", data, message: { message_id: m.message_id, from: this.bot, ...this.at(chat), date: 1, text: m.text } } });
    return id;
  }

  /** The buttons under a bot's message, as their labels and data. */
  buttons(messageId: number): { label: string; id: string }[] {
    const m = this.sent.find((x) => x.message_id === messageId);
    return (m?.reply_markup?.inline_keyboard ?? []).flat().map((b: any) => ({ label: b.text, id: b.callback_data }));
  }

  /** The platform hands the same message out again, under a new update id. */
  again(message: any): void { this.push({ message }); }

  edit(message: any, text: string): void { this.push({ edited_message: { ...message, text, edit_date: Math.floor(Date.now() / 1000) } }); }

  /** The Hub holds a read open and every update was handed to it. */
  caughtUp(): boolean { return this.parked > 0 && this.updates.every((x) => x.update_id <= this.served); }

  /** The stretches between `from` and `to` in which a chat showed no typing, as [start, end] in ms. */
  typingGaps(chat: number | string, from: number, to: number): [number, number][] {
    const shown: [number, number][] = [];
    for (const e of this.typingSeen.filter((x) => x.chat === String(chat))) {
      const last = shown.at(-1);
      if (e.kind === "message") { if (last && last[1] > e.at) last[1] = e.at; continue; }
      if (last && last[1] >= e.at) last[1] = e.at + 5000;
      else shown.push([e.at, e.at + 5000]);
    }
    const gaps: [number, number][] = [];
    let at = from;
    for (const [a, b] of shown) {
      if (b <= at) continue;
      if (a > at) gaps.push([at, Math.min(a, to)]);
      at = Math.max(at, b);
      if (at >= to) break;
    }
    if (at < to) gaps.push([at, to]);
    return gaps.filter(([a, b]) => b > a);
  }

  posts(chat: number | string): string[] { return this.sent.filter((s) => s.chat === String(chat)).map((s) => s.text); }

  private ok(result: unknown): Response { return Response.json({ ok: true, result }); }
  private no(code: number, description: string): Response { return Response.json({ ok: false, error_code: code, description }, { status: code }); }

  private async handle(req: Request): Promise<Response> {
    const u = new URL(req.url);
    const file = u.pathname.match(/^\/file\/bot([^/]+)\/(.+)$/);
    if (file) {
      if (file[1] !== this.token) return new Response("Unauthorized", { status: 401 });
      const f = this.files.get(file[2]!);
      if (!f) return new Response("Not Found", { status: 404 });
      if (f.fail > 0) { f.fail--; return new Response("Bad Gateway", { status: 502 }); }
      return new Response(f.bytes);
    }
    const m = u.pathname.match(/^\/bot([^/]+)\/(\w+)$/);
    if (!m) return this.no(404, "Not Found");
    let body: any;
    if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
      const form = await req.formData();
      body = {};
      for (const [k, v] of form.entries()) body[k] = typeof v === "string" ? v : withBytes({ name: v.name, text: await v.text() }, new Uint8Array(await v.arrayBuffer()));
    } else body = req.method === "POST" ? await req.json().catch(() => ({})) : Object.fromEntries(u.searchParams);
    this.requests.push({ method: m[2]!, body, at: this.now().getTime() });
    if (m[1] !== this.token) return this.no(401, "Unauthorized");
    if (this.failMethods.has(m[2]!) || this.failPlaces.has(String(body.chat_id))) return this.no(502, "Bad Gateway");
    // A bot's message is kept under its place; an edit or a delete names only its chat.
    const place = body.message_thread_id ? `${body.chat_id}:${body.message_thread_id}` : String(body.chat_id);
    const inChat = (x: { chat: string }) => x.chat.split(":")[0] === String(body.chat_id);
    if (/^send(Message|Photo|Document)$/.test(m[2]!) && body.message_thread_id && !this.topics.has(place)) return this.no(400, "Bad Request: message thread not found");
    switch (m[2]) {
      case "createForumTopic": {
        if (!this.bot.has_topics_enabled) return this.no(400, "Bad Request: the chat is not a forum");
        const made = this.topic(Number(body.chat_id), this.bot.id, body.name);
        if (this.loseTopicAnswer) { this.loseTopicAnswer = false; return this.no(502, "Bad Gateway"); }
        return this.ok({ message_thread_id: Number(made.split(":")[1]), name: body.name, icon_color: 7322096 });
      }
      case "editForumTopic": {
        if (!this.topics.has(place)) return this.no(400, "Bad Request: TOPIC_ID_INVALID");
        this.topic(Number(body.chat_id), this.bot.id, body.name, place);
        return this.ok(true);
      }
      case "deleteForumTopic": {
        if (!this.topics.delete(place)) return this.no(400, "Bad Request: TOPIC_ID_INVALID");
        this.sent = this.sent.filter((x) => x.chat !== place);
        return this.ok(true);
      }
      case "getMe": return this.ok(this.bot);
      case "getUpdates": {
        const offset = Number(body.offset ?? 0);
        // An offset confirms every update before it: those are gone from the platform for good.
        if (offset) this.updates = this.updates.filter((x) => x.update_id >= offset);
        const ready = () => this.updates.filter((x) => x.update_id >= offset);
        if (!ready().length && Number(body.timeout ?? 0) > 0) {
          this.parked++;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, Math.min(Number(body.timeout) * 1000, this.holdMs));
            this.waiting.push(() => { clearTimeout(timer); resolve(); });
            req.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); });
          });
          this.parked--;
        }
        const out = ready().slice(0, 100);
        for (const x of out) this.served = Math.max(this.served, x.update_id);
        return this.ok(out);
      }
      case "sendMessage": {
        const chat = place;
        if (this.onPost) await this.onPost(chat, body.text);
        if (this.failing && this.failing.times > 0) { this.failing.times--; return this.no(this.failing.code, this.failing.code === 429 ? "Too Many Requests: retry after 5" : "Bad Gateway"); }
        if (typeof body.text !== "string" || !body.text || body.text.length > 4096) return this.no(400, "Bad Request: message is too long");
        const sent = { chat, text: body.text, message_id: this.nextMessage++, at: this.now().getTime(), ...(body.entities ? { entities: body.entities } : {}), ...(body.reply_markup ? { reply_markup: body.reply_markup } : {}) };
        this.sent.push(sent);
        this.typingSeen.push({ chat, at: this.now().getTime(), kind: "message" });
        return this.ok({ message_id: sent.message_id, from: this.bot, ...this.at(chat), date: Math.floor(Date.now() / 1000), text: body.text });
      }
      case "sendPhoto": {
        // A photo "must be at most 10 MB in size" (Bot API: sendPhoto).
        const chat = place;
        if (this.failing && this.failing.times > 0) { this.failing.times--; return this.no(this.failing.code, "Bad Gateway"); }
        if (typeof body.photo !== "object") return this.no(400, "Bad Request: there is no photo in the request");
        if (body.photo.bytes.length > 10 * 1024 * 1024) return this.no(400, "Bad Request: PHOTO_INVALID_DIMENSIONS");
        const sent = { chat, text: String(body.caption ?? ""), message_id: this.nextMessage++, photo: withBytes({ name: body.photo.name }, body.photo.bytes) };
        this.sent.push(sent);
        return this.ok({ message_id: sent.message_id, from: this.bot, ...this.at(chat), date: Math.floor(Date.now() / 1000) });
      }
      case "sendDocument": {
        const chat = place;
        if (this.failing && this.failing.times > 0) { this.failing.times--; return this.no(this.failing.code, "Bad Gateway"); }
        if (typeof body.document !== "object") return this.no(400, "Bad Request: there is no document in the request");
        // "Bots can currently send files of any type of up to 50 MB in size" (Bot API: sendDocument).
        if (body.document.bytes.length > 50 * 1024 * 1024) return this.no(413, "Request Entity Too Large");
        const sent = { chat, text: String(body.caption ?? ""), message_id: this.nextMessage++, document: body.document };
        this.sent.push(sent);
        this.typingSeen.push({ chat, at: this.now().getTime(), kind: "message" });
        return this.ok({ message_id: sent.message_id, from: this.bot, ...this.at(chat), date: Math.floor(Date.now() / 1000) });
      }
      case "sendChatAction":
        if (body.action === "typing") this.typingSeen.push({ chat: place, at: this.now().getTime(), kind: "typing" });
        return this.ok(true);
      case "editMessageText": {
        const x = this.sent.find((y) => inChat(y) && y.message_id === Number(body.message_id));
        if (!x) return this.no(400, "Bad Request: message to edit not found");
        if (this.failing && this.failing.times > 0) { this.failing.times--; return this.no(this.failing.code, "Bad Gateway"); }
        if (typeof body.text !== "string" || !body.text || body.text.length > 4096) return this.no(400, "Bad Request: message is too long");
        const markup = body.reply_markup ?? undefined;
        if (x.text === body.text && JSON.stringify(x.entities ?? null) === JSON.stringify(body.entities ?? null) && JSON.stringify(x.reply_markup?.inline_keyboard ?? []) === JSON.stringify(markup?.inline_keyboard ?? [])) {
          return this.no(400, "Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message");
        }
        x.text = body.text;
        if (body.entities) x.entities = body.entities; else delete x.entities;
        if (markup) x.reply_markup = markup; else delete x.reply_markup;
        this.edits.push({ chat: x.chat, message_id: x.message_id, text: x.text, ...(markup ? { reply_markup: markup } : {}) });
        return this.ok({ message_id: x.message_id, ...this.at(x.chat), text: x.text });
      }
      case "pinChatMessage": return this.ok(true);
      case "deleteMessage": {
        // A message can only be deleted if it was sent less than 48 hours ago (Bot API: deleteMessage); the words are this fake's.
        const old = this.sent.find((y) => inChat(y) && y.message_id === Number(body.message_id));
        if (old?.at !== undefined && this.now().getTime() - old.at >= 48 * 3_600_000) return this.no(400, "Bad Request: message can't be deleted");
        const before = this.sent.length;
        this.sent = this.sent.filter((y) => !(inChat(y) && y.message_id === Number(body.message_id)));
        return before === this.sent.length ? this.no(400, "Bad Request: message to delete not found") : this.ok(true);
      }
      case "answerCallbackQuery": {
        const id = String(body.callback_query_id);
        if (!id.startsWith("query-") || this.answers.has(id)) return this.no(400, "Bad Request: query is too old and response timeout expired or query ID is invalid");
        this.answers.set(id, { ...(body.text ? { text: body.text } : {}) });
        return this.ok(true);
      }
      case "getFile": {
        const id = String(body.file_id);
        // "Bots can download files of up to 20MB in size" (Bot API: getFile).
        if ((this.files.get(id)?.bytes.length ?? 0) > 20 * 1024 * 1024) return this.no(400, "Bad Request: file is too big");
        return this.files.has(id) ? this.ok({ file_id: id, file_unique_id: id, file_path: id }) : this.no(400, "Bad Request: invalid file_id");
      }
      case "getChat": {
        const id = String(body.chat_id);
        if (id.startsWith("-")) return this.ok({ id: Number(id), type: "group", title: "group", permissions: this.groupRights.get(id) ?? { can_send_messages: true, can_send_documents: true } });
        const p = this.users.get(Number(body.chat_id));
        return p ? this.ok({ id: p.id, type: "private", first_name: p.first_name, ...(p.last_name ? { last_name: p.last_name } : {}) }) : this.no(400, "Bad Request: chat not found");
      }
      case "getChatMember": {
        const m = this.members.get(String(body.chat_id)) ?? "left";
        return this.ok(typeof m === "string" ? { status: m, user: this.bot } : { ...m, user: this.bot });
      }
    }
    return this.no(404, "Not Found: method not found");
  }
}

/** An uploaded file's bytes, kept beside its name and text but out of what a test compares them by. */
export function withBytes<T extends object>(o: T, bytes: Uint8Array): T & { bytes: Uint8Array } {
  return Object.defineProperty(o, "bytes", { value: bytes, enumerable: false }) as T & { bytes: Uint8Array };
}

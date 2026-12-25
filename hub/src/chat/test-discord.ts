// Test-only: a fake Discord, a Bun.serve on 127.0.0.1 with a random port, speaking only the REST endpoints the Hub's
// adapter uses, in Discord's own JSON shapes (Discord's API docs: messages, channels, guilds, roles, members,
// applications, permissions, signed attachment URLs). A test drives it as a person would: write in a channel, attach a
// file, reply, edit or delete a message, have a post fail; and as a server owner would: roles, overwrites, the bot's
// intents.
import { systemClock, type Clock } from "../clock.ts";
import { withBytes } from "./test-telegram.ts";

export interface FakeAttachment { id: string; filename: string; content_type: string; size: number }
export interface FakeMessage {
  id: string; channel_id: string; type: number; author: { id: string; username: string; global_name?: string | null; bot?: boolean };
  content: string; timestamp: string; edited_timestamp: string | null; flags: number; embeds?: { description: string; color?: number }[];
  attachments: FakeAttachment[];
  message_reference?: { message_id: string; channel_id: string };
  /** Leave `referenced_message` out of a reply, as Discord does when it did not fetch the original. */
  unfetched?: boolean;
  /** A file the bot posted, as its name and its text. */
  posted?: { name: string; text: string; bytes?: Uint8Array }[];
  /** A forward: Discord copies the forwarded message's words, files and stickers into the snapshot. */
  message_snapshots?: { message: { content: string; attachments: FakeAttachment[]; sticker_items?: FakeSticker[] } }[];
  sticker_items?: FakeSticker[];
  /** The buttons under a bot's message, as Discord's components. */
  components?: any[];
  /** The emoji the bot put on a message. */
  reactions?: string[];
}
/** A sticker as a message carries it; format 1 is PNG, 4 is GIF (Discord's sticker object). */
export interface FakeSticker { id: string; name: string; format_type: number }
export interface Overwrite { id: string; type: number; allow: string; deny: string }
export interface FakeChannel { id: string; name: string; type: number; guild_id: string; parent_id: string | null; permission_overwrites: Overwrite[]; last_message_id?: string }
export interface Seen { method: string; path: string; query: Record<string, string>; body: any; at: number }

const EPOCH = 1_420_070_400_000n;
/** A channel put into a category of 50: Discord's form error on parent_id. */
const CATEGORY_FULL = { message: "Invalid Form Body", code: 50035, errors: { parent_id: { _errors: [{ code: "CHANNEL_PARENT_MAX_CHANNELS", message: "Maximum number of channels in category reached (50)" }] } } };
// Permission bits from Discord's permissions topic.
const ADMINISTRATOR = 1n << 3n;
const VIEW_AUDIT_LOG = 1n << 7n;
const EVERYONE = (1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 15n) | (1n << 6n) | (1n << 38n) | (1n << 35n) | (1n << 36n);
const MANAGE_ROLES = 1n << 28n;
const MANAGER = (1n << 4n) | MANAGE_ROLES | VIEW_AUDIT_LOG;
/** The application flags that let a bot read message content (GATEWAY_MESSAGE_CONTENT, ..._LIMITED). */
const CONTENT = (1 << 18) | (1 << 19);

/** The strip beside a message that waits for its person: all but its first line. */
export const stripOf = (m: { embeds?: { description: string; color?: number }[] }): string | null => m.embeds?.find((e) => e.color !== undefined)?.description ?? null;
/** A message's words as a person sees them, those in its strip too. */
export const shown = (m: { content: string; embeds?: { description: string; color?: number }[] }): string => [m.content, stripOf(m)].filter((x) => x !== null).join("\n");

export class FakeDiscord {
  token = "discord-test-token";
  readonly bot = { id: "900000000000000001", username: "Hub", bot: true };
  readonly guild = { id: "800000000000000001", name: "Lind household", owner_id: "700000000000000001" };
  /** The bot's application: with the Message Content intent switched on in its settings (the limited one). */
  applicationUnavailable = false;
  /** The messages the bot pinned. */
  pins: string[] = [];
  application = { id: "900000000000000001", flags: 1 << 19 };
  /** The server's roles; the one with the guild's id is @everyone. */
  roles = new Map<string, { id: string; name: string; permissions: string }>();
  /** Each member's roles. */
  members = new Map<string, string[]>();
  servers = new Map<string, { guild: { id: string; name: string; owner_id: string }; roles: Map<string, { id: string; name: string; permissions: string }>; members: Map<string, string[]> }>();
  joined = new Set<string>();
  users = new Map<string, { id: string; username: string; global_name: string | null }>();
  channels = new Map<string, FakeChannel>();
  messages: FakeMessage[] = [];
  requests: Seen[] = [];
  /** Discord's route buckets: a window may start exhausted, or allow calls before Remaining reaches zero. */
  limits: { method: string; path: string; until: number; remaining: number; bucket: string; global?: boolean; bodyOnly?: boolean; headerOnly?: boolean; absolute?: boolean }[] = [];
  files = new Map<string, { bytes: Uint8Array; fail: number; hold?: Promise<void>; signature: number }>();
  /** How many fetches of one message by its id fail with a 503 before they are answered. */
  messageFetchFails = 0;
  /** Reads of a channel held until the promise resolves. */
  heldReads = new Map<string, Promise<void>>();
  /** Posts that fail before they are taken: a status, how many times. */
  failing: { status: number; times: number; message?: string; channel?: string } | null = null;
  /** Called with each post as it arrives, before it is taken. */
  onPost: ((channel: string, content: string) => Promise<void> | void) | null = null;
  /** How many more edits of a bot's message fail with a 503. */
  failingEdits = 0;
  /** Exercise both readings of Edit Channel Permissions: all submitted bits, or newly changed bits. */
  strictOverwriteBits = false;
  /** How many more deletes of a message fail with a 503. */
  failingDeletes = 0;
  /** Each edit of a bot's message, in order: its id and the content it got. */
  edits: { id: string; content: string; components: any[] }[] = [];
  /** Every answer to a press the Hub sent, by the interaction's id. */
  interactions = new Map<string, any>();
  followups: any[] = [];
  /** The gateway connections that identified or resumed, and what each was sent and sent back. */
  gateway: { identified: boolean; heartbeats: number; identify?: any; resume?: any; session?: string; path: string; ws: any }[] = [];
  /** The heartbeat interval Hello gives. */
  heartbeatMs = 41_250;
  /** Whether a heartbeat gets its ACK: off, the connection is as good as dead (Discord's gateway topic, sending heartbeats). */
  ackHeartbeats = true;
  /** How many connections identified, over the whole test. */
  identifies = 0;
  resumes = 0;
  sessions = new Map<string, { events: any[] }>();
  /** Get Gateway Bot answered only once this resolves. */
  holdGateway: Promise<void> | null = null;
  /** The message each press was under, by the press. */
  private readonly pressedUnder = new Map<string, string>();
  private waitingPresses = new Map<string, { resolve(): void; expires: number }>();
  private seq = 0;
  /** The platform's clock: a message's id and time are taken from it. A test hands it the Hub's pinned clock. */
  now: () => Date = () => this.clock.now();
  private last = 0n;
  private server: ReturnType<typeof Bun.serve>;

  constructor(private readonly clock: Clock = systemClock) {
    this.server = Bun.serve({
      hostname: "127.0.0.1", port: 0, idleTimeout: 0,
      fetch: (r, server) => (["/gateway", "/resume"].includes(new URL(r.url).pathname) && server.upgrade(r, { data: { path: new URL(r.url).pathname } }) ? undefined : this.handle(r)),
      // Discord gateway: Hello, READY after Identify, missed events and RESUMED after Resume, heartbeat ACKs.
      websocket: {
        open: (ws) => { this.gateway.push({ identified: false, heartbeats: 0, path: (ws.data as { path: string }).path, ws }); ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: this.heartbeatMs } })); },
        message: (ws, raw) => {
          const c = this.gateway.find((g) => g.ws === ws);
          const m = JSON.parse(String(raw));
          if (!c) return;
          if (m.op === 2) {
            if (m.d?.token !== this.token) { ws.close(4004, "Authentication failed."); return; }
            c.identified = true; c.identify = m.d; this.identifies++;
            c.session = `fake-session-${this.identifies}`;
            this.sessions.set(c.session, { events: [] });
            ws.send(JSON.stringify({ op: 0, t: "READY", s: ++this.seq, d: { v: 10, user: this.bot, session_id: c.session, resume_gateway_url: `ws://127.0.0.1:${this.server.port}/resume` } }));
          }
          if (m.op === 6) {
            c.resume = m.d;
            if (m.d?.token !== this.token) { ws.close(4004, "Authentication failed."); return; }
            const session = this.sessions.get(m.d?.session_id);
            if (!session) { ws.send(JSON.stringify({ op: 9, d: false })); return; }
            if (typeof m.d.seq !== "number" || m.d.seq > this.seq) { ws.close(4007, "Invalid sequence."); return; }
            c.session = m.d.session_id; c.identified = true; this.resumes++;
            for (const event of session.events) if (event.s > m.d.seq) ws.send(JSON.stringify(event));
            ws.send(JSON.stringify({ op: 0, t: "RESUMED", s: ++this.seq, d: {} }));
          }
          if (m.op === 1) { c.heartbeats++; if (this.ackHeartbeats) ws.send(JSON.stringify({ op: 11 })); }
        },
        close: (ws, code) => {
          const session = this.gateway.find((g) => g.ws === ws)?.session;
          if (session && [1000, 1001, 4007, 4009].includes(code)) this.sessions.delete(session);
          this.gateway = this.gateway.filter((g) => g.ws !== ws); },
      },
    }) as ReturnType<typeof Bun.serve>;
    this.servers.set(this.guild.id, { guild: this.guild, roles: this.roles, members: this.members });
    this.joined.add(this.guild.id);
    this.roles.set(this.guild.id, { id: this.guild.id, name: "@everyone", permissions: String(EVERYONE) });
    const hub = this.role("Hub", MANAGER);
    this.members.set(this.bot.id, [hub]);
  }

  get url(): string { return `http://127.0.0.1:${this.server.port}/api/v10`; }
  private get host(): string { return `http://127.0.0.1:${this.server.port}`; }
  stop(): void { for (const g of this.gateway) g.ws.close(); this.server.stop(true); }

  /** A new snowflake at the platform's now, later than every one before it (Discord's reference: snowflakes). */
  id(): string {
    const at = (BigInt(this.now().getTime()) - EPOCH) << 22n;
    this.last = at > this.last ? at : this.last + 1n;
    return String(this.last);
  }

  addServer(name: string, joined = true): string {
    const id = this.id();
    const guild = { id, name, owner_id: this.id() };
    const roles = new Map([[id, { id, name: "@everyone", permissions: String(EVERYONE) }]]);
    const members = new Map<string, string[]>();
    this.servers.set(id, { guild, roles, members });
    const hub = this.role("Hub", MANAGER, id);
    members.set(this.bot.id, [hub]);
    if (joined) this.joined.add(id);
    return id;
  }

  role(name: string, permissions: bigint, server = this.guild.id): string {
    const id = this.id();
    this.servers.get(server)!.roles.set(id, { id, name, permissions: String(permissions) });
    return id;
  }

  person(id: string, name: string, roles: string[] = [], server = this.guild.id): void {
    this.users.set(id, { id, username: name.toLowerCase().replace(/\s+/g, "."), global_name: name });
    this.servers.get(server)!.members.set(id, roles);
  }

  channel(name: string, type = 0, parent: string | null = null, by: string = this.guild.owner_id, server = this.guild.id): FakeChannel {
    const c: FakeChannel = { id: this.id(), name, type, guild_id: server, parent_id: parent, permission_overwrites: [] };
    this.channels.set(c.id, c);
    this.audit.unshift({ id: this.id(), action_type: 10, target_id: c.id, user_id: by, guild_id: server });
    return c;
  }

  /** The guild's audit log, newest first: who made each channel (Discord's audit log resource). */
  audit: { id: string; action_type: number; target_id: string; user_id: string; guild_id?: string; reason?: string }[] = [];
  /** Overwrite writes (Edit Channel Permissions) that fail with Discord's 503 before they are taken: how many. */
  failingOverwrites = 0;
  /** Channel posts (Create Guild Channel) that fail before they are taken: a status and how many times; 0 makes the channel and then fails with no answer of it. */
  failingChannels: { status: number; times: number } | null = null;
  /** Channel edits (Modify Channel) that fail with Discord's 503 before they are taken. */
  failingChannelEdits = 0;
  /** Reads of the channel list (Get Guild Channels) that fail with Discord's 503: how many. */
  failingLists = 0;

  /** A person writes where Discord lets them: null when they lack Send Messages there, as an archived chat denies it. */
  write(channel: string, account: string, content: string): FakeMessage | null {
    const needed = (1n << 10n) | (1n << 11n);
    if ((this.effective(channel, account) & needed) !== needed) return null;
    return this.say(channel, account, content);
  }

  /**
   * A person deletes a channel by hand: its messages go with it. A deleted category's channels stay, with no parent
   * (Discord's channel resource, Delete/Close Channel).
   */
  removeChannel(id: string): void {
    this.channels.delete(id);
    for (const c of this.channels.values()) if (c.parent_id === id) c.parent_id = null;
    this.messages = this.messages.filter((m) => m.channel_id !== id);
  }

  /** A category holds at most 50 channels, those the bot cannot view included. */
  full(category: string): boolean { return [...this.channels.values()].filter(c => c.parent_id === category).length >= 50; }

  /** A member's permissions on the server, from @everyone and their roles. */
  serverRights(member: string, server = this.guild.id): bigint {
    const { roles, members } = this.servers.get(server)!;
    let p = 0n;
    for (const r of [server, ...(members.get(member) ?? [])]) p |= BigInt(roles.get(r)?.permissions ?? 0);
    return p;
  }

  /**
   * Whether the bot may view a channel: View Channel there, and a category when it may view it or any channel in it
   * (Discord's channel resource, Obfuscated Channels).
   */
  visible(c: FakeChannel): boolean {
    const view = (id: string) => (this.effective(id, this.bot.id) & (1n << 10n)) !== 0n;
    if (!this.joined.has(c.guild_id)) return false;
    return view(c.id) || (c.type === 4 && [...this.channels.values()].some((x) => x.parent_id === c.id && view(x.id)));
  }

  /** A member's permissions in a channel, by the order Discord's permissions topic gives. */
  effective(channel: string, member: string): bigint {
    const server = this.channels.get(channel)?.guild_id ?? this.guild.id;
    const { guild, roles, members } = this.servers.get(server)!;
    if (member === guild.owner_id) return ~0n;
    const mine = members.get(member) ?? [];
    let p = BigInt(roles.get(server)!.permissions);
    for (const r of mine) p |= BigInt(roles.get(r)?.permissions ?? 0);
    if (p & ADMINISTRATOR) return ~0n;
    const o = this.channels.get(channel)?.permission_overwrites ?? [];
    const everyone = o.find((x) => x.id === server);
    if (everyone) p = (p & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
    let allow = 0n, deny = 0n;
    for (const x of o) if (x.type === 0 && mine.includes(x.id)) { allow |= BigInt(x.allow); deny |= BigInt(x.deny); }
    p = (p & ~deny) | allow;
    const own = o.find((x) => x.type === 1 && x.id === member);
    if (own) p = (p & ~BigInt(own.deny)) | BigInt(own.allow);
    return p;
  }

  /** A person writes in a channel; files are attached as name and bytes, `voice` marks a voice message. */
  say(channel: string, account: string, content: string, opts: { files?: { name: string; type: string; bytes?: string; fail?: number }[]; replyTo?: string; unfetched?: boolean; voice?: boolean; at?: Date; stickers?: FakeSticker[]; forward?: { content: string; files?: { name: string; type: string; bytes?: string }[]; stickers?: FakeSticker[] } } = {}): FakeMessage {
    const u = this.users.get(account) ?? { id: account, username: `user${account}`, global_name: null };
    const id = this.id();
    const m: FakeMessage = {
      id, channel_id: channel, type: opts.replyTo ? 19 : 0, author: { id: u.id, username: u.username, global_name: u.global_name }, content,
      timestamp: (opts.at ?? this.now()).toISOString(), edited_timestamp: null, flags: opts.voice ? 1 << 13 : 0,
      attachments: this.attach(opts.files ?? []),
      ...(opts.stickers ? { sticker_items: opts.stickers } : {}),
      ...(opts.forward ? { message_snapshots: [{ message: { content: opts.forward.content, attachments: this.attach(opts.forward.files ?? []), ...(opts.forward.stickers ? { sticker_items: opts.forward.stickers } : {}) } }] } : {}),
      ...(opts.replyTo ? { message_reference: { message_id: opts.replyTo, channel_id: channel } } : {}),
      ...(opts.unfetched ? { unfetched: true } : {}),
    };
    this.messages.push(m);
    // A text channel names its newest message (Discord's channel resource, last_message_id).
    const c = this.channels.get(channel);
    if (c) c.last_message_id = id;
    return m;
  }

  private attach(files: { name: string; type: string; bytes?: string; fail?: number }[]): FakeAttachment[] {
    return files.map((f) => {
      const aid = this.id();
      const bytes = new TextEncoder().encode(f.bytes ?? `bytes of ${f.name}`);
      this.files.set(aid, { bytes, fail: f.fail ?? 0, signature: 1 });
      return { id: aid, filename: f.name, content_type: f.type, size: bytes.length };
    });
  }

  /**
   * A person presses a button under a bot's message: an INTERACTION_CREATE of type MESSAGE_COMPONENT on every
   * identified gateway connection, with `member` in a server and `user` in a private chat. Discord waits 3 seconds for
   * the answer; with none, the press fails where the person sees it and nothing changes (AP17).
   */
  async press(message: string, account: string, customId: string, opts: { dm?: boolean; waitMs?: number; /** What is written in the box a button opened, sent with the box's own id. */ said?: string } = {}): Promise<{ answered: boolean; response?: any }> {
    const m = this.messages.find((x) => x.id === message)!;
    const user = this.users.get(account) ?? { id: account, username: `user${account}`, global_name: null };
    const id = this.id();
    const token = `interaction-token-${id}`;
    this.pressedUnder.set(id, message);
    const d = {
      id, token, type: opts.said === undefined ? 3 : 5, application_id: this.application.id, channel_id: m.channel_id, message: this.shown(m, false),
      data: opts.said !== undefined ? { custom_id: customId, components: [{ type: 1, components: [{ type: 4, custom_id: "said", value: opts.said }] }] } : m.components?.some((r: any) => r.components.some((c: any) => c.type === 3 && c.options.some((o: any) => o.value === customId))) ? { custom_id: "menu", component_type: 3, values: [customId] } : { custom_id: customId, component_type: 2 }, ...(opts.dm ? { user } : { guild_id: this.channels.get(m.channel_id)!.guild_id, member: { user, roles: this.servers.get(this.channels.get(m.channel_id)!.guild_id)!.members.get(account) ?? [] } }),
    };
    const live = this.gateway.filter((g) => g.identified);
    if (!this.sessions.size) return { answered: false };
    const answered = new Promise<void>((resolve) => this.waitingPresses.set(id, { resolve, expires: this.now().getTime() + (opts.waitMs ?? 3000) }));
    for (const [id, session] of this.sessions) {
      const event = { op: 0, t: "INTERACTION_CREATE", s: ++this.seq, d };
      session.events.push(event);
      for (const g of live) if (g.session === id) g.ws.send(JSON.stringify(event));
    }
    let stop!: () => void;
    const limit = new Promise<void>((resolve) => { stop = this.clock.every(opts.waitMs ?? 3000, resolve); });
    await Promise.race([answered, limit]);
    stop();
    this.waitingPresses.delete(id);
    return this.interactions.has(id) ? { answered: true, response: this.interactions.get(id) } : { answered: false };
  }

  /** The buttons under a bot's message, as their labels and ids. */
  buttons(message: string): { label: string; id: string }[] {
    const m = this.messages.find((x) => x.id === message);
    return (m?.components ?? []).flatMap((row: any) => row.components.map((b: any) => ({ label: b.label, id: b.custom_id })));
  }

  edit(id: string, content: string): void {
    const m = this.messages.find((x) => x.id === id)!;
    m.content = content;
    m.edited_timestamp = this.now().toISOString();
  }

  remove(id: string): void { this.messages = this.messages.filter((m) => m.id !== id); }

  /** The bot's posts in a channel, oldest first. */
  posts(channel: string): string[] {
    return this.messages.filter((m) => m.channel_id === channel && m.author.id === this.bot.id).map((m) => m.content);
  }

  /** The files the bot posted in a channel, oldest first. */
  postedFiles(channel: string): { name: string; text: string; bytes?: Uint8Array; caption: string }[] {
    return this.messages.filter((m) => m.channel_id === channel && m.posted).flatMap((m) => m.posted!.map((f) => ({ ...f, caption: m.content })));
  }

  /** A file's download fails `times` more times; `hold` keeps it from coming until it resolves. */
  fileFails(attachment: string, times: number): void { this.files.get(attachment)!.fail = times; }
  holdFile(attachment: string, until: Promise<void>): void { this.files.get(attachment)!.hold = until; }
  /** The signed address handed out so far for a file expires; a read of its message gives a new one. */
  expire(attachment: string): void { this.files.get(attachment)!.signature++; }
  /** The reads of a channel wait until `until` resolves. */
  holdRead(channel: string, until: Promise<void>): void { this.heldReads.set(channel, until); }

  /** A message as Discord sends it: content and files only with the content intent, signed file addresses, the original of a reply. */
  private shown(m: FakeMessage, deep = true): unknown {
    const content = (this.application.flags & CONTENT) !== 0 || m.author.id === this.bot.id;
    const at = Math.floor(this.now().getTime() / 1000);
    const { unfetched, posted, ...rest } = m;
    const signed = (list: FakeAttachment[]) => list.map((a) => {
      const f = this.files.get(a.id);
      const query = `ex=${(at + 86_400).toString(16)}&is=${at.toString(16)}&hm=sig${f?.signature ?? 0}`;
      return { ...a, url: `${this.host}/attachments/${m.channel_id}/${a.id}/${a.filename}?${query}` };
    });
    const out: any = {
      ...rest,
      content: content ? m.content : "",
      attachments: content ? signed(m.attachments) : [],
      ...(m.message_snapshots ? { message_snapshots: m.message_snapshots.map((x) => ({ message: { ...x.message, content: content ? x.message.content : "", attachments: content ? signed(x.message.attachments) : [] } })) } : {}),
    };
    if (deep && m.message_reference && !unfetched) {
      const original = this.messages.find((x) => x.id === m.message_reference!.message_id);
      out.referenced_message = original ? this.shown(original, false) : null;
    }
    return out;
  }

  private json(body: unknown, status = 200): Response { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }

  private async handle(req: globalThis.Request): Promise<Response> {
    const u = new URL(req.url);
    let body: any = null;
    const type = req.headers.get("content-type") ?? "";
    if (req.method !== "GET" && type.startsWith("multipart/form-data")) {
      const form = await req.formData();
      body = JSON.parse(String(form.get("payload_json") ?? "{}"));
      body.uploads = [];
      for (const [name, v] of form.entries()) if (name.startsWith("files[") && typeof v !== "string") body.uploads.push(withBytes({ name: v.name, text: await v.text() }, new Uint8Array(await v.arrayBuffer())));
      // A file over the upload limit is refused whole (Discord's reference: uploading files, 20 MiB by default).
      if (body.uploads.some((x: { bytes: Uint8Array }) => x.bytes.length > 20 * 1024 * 1024)) return this.json({ message: "Request entity too large", code: 40005 }, 413);
    } else if (req.method !== "GET") body = await req.text().then((t) => (t ? JSON.parse(t) : null));
    this.requests.push({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body, at: this.now().getTime() });
    const rate = this.limits.find((x) => x.until > this.now().getTime() && ((x.method === req.method && u.pathname === `/api/v10${x.path}`) || (x.global && x.remaining <= 0 && u.pathname.startsWith("/api/v10/") && !u.pathname.startsWith("/api/v10/interactions/"))));
    const headers: Record<string, string> = {};
    if (rate) {
      const retry = (rate.until - this.now().getTime()) / 1000;
      if (!rate.bodyOnly) {
        Object.assign(headers, { "X-RateLimit-Bucket": rate.bucket, "X-RateLimit-Limit": "1", "X-RateLimit-Remaining": String(Math.max(0, rate.remaining - 1)),
          "X-RateLimit-Reset": String(rate.until / 1000) });
        if (!rate.absolute) headers["X-RateLimit-Reset-After"] = String(retry);
      }
      if (rate.remaining <= 0) {
        if (!rate.bodyOnly) {
          headers["Retry-After"] = String(retry);
          headers["X-RateLimit-Scope"] = rate.global ? "global" : "user";
          if (rate.global) headers["X-RateLimit-Global"] = "true";
        }
        return new Response(JSON.stringify({ message: "You are being rate limited.", ...(rate.headerOnly ? {} : { retry_after: retry, global: !!rate.global }) }),
          { status: 429, headers: { "Content-Type": "application/json", ...headers } });
      }
      rate.remaining--;
    }
    const response = await this.route(req, u, body);
    for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
    return response;
  }

  private async route(req: globalThis.Request, u: URL, body: any): Promise<Response> {
    const sticker = u.pathname.match(/^\/stickers\/(\d+)\.(png|gif|json)$/);
    if (sticker) return new Response(`bytes of sticker ${sticker[1]}`);
    const file = u.pathname.match(/^\/attachments\/\d+\/(\d+)\//);
    if (file) {
      const f = this.files.get(file[1]!);
      if (!f || u.searchParams.get("hm") !== `sig${f.signature}`) return new Response("This content is no longer available.", { status: 404 });
      if (f.hold) await f.hold;
      if (f.fail > 0) { f.fail--; return new Response("upstream failed", { status: 503 }); }
      return new Response(f.bytes);
    }
    if (req.headers.get("authorization") !== `Bot ${this.token}`) return this.json({ message: "401: Unauthorized", code: 0 }, 401);
    const p = u.pathname.replace(/^\/api\/v10/, "");
    // Every channel endpoint distinguishes a deleted channel from one the bot cannot view.
    const channelId = p.match(/^\/channels\/(\d+)(?:\/|$)/)?.[1];
    if (channelId) {
      const channel = this.channels.get(channelId);
      if (!channel) return this.json({ message: "Unknown Channel", code: 10003 }, 404);
      if (!this.visible(channel)) return this.json({ message: "Missing Access", code: 50001 }, 403);
    }
    const serverId = p.match(/^\/guilds\/(\d+)(?:\/|$)/)?.[1];
    if (serverId && !this.joined.has(serverId)) return this.json({ message: "Unknown Guild", code: 10004 }, 404);
    const server = this.servers.get(serverId ?? this.guild.id)!;
    let m: RegExpMatchArray | null;
    if (serverId && p === `/guilds/${serverId}`) return this.json(server.guild);
    if (p === "/users/@me" && req.method === "GET") return this.json(this.bot);
    if (p === "/applications/@me") return this.applicationUnavailable ? this.json({ message: "Service Unavailable" }, 503) : this.json(this.application);
    if (p === "/users/@me/guilds") return this.json([...this.joined].map(id => ({ ...this.servers.get(id)!.guild, permissions: String(this.serverRights(this.bot.id, id)) })));
    if ((m = p.match(/^\/users\/(\d+)$/))) { const x = this.users.get(m[1]!); return x ? this.json(x) : this.json({ message: "Unknown User", code: 10013 }, 404); }
    if ((m = p.match(/^\/guilds\/(\d+)\/roles$/))) return this.json([...server.roles.values()]);
    if ((m = p.match(/^\/guilds\/(\d+)\/members\/(\d+)$/))) {
      const roles = server.members.get(m[2]!);
      return roles ? this.json({ user: { id: m[2] }, roles }) : this.json({ message: "Unknown Member", code: 10007 }, 404);
    }
    if ((m = p.match(/^\/guilds\/(\d+)\/audit-logs$/))) {
      // Get Guild Audit Log requires the VIEW_AUDIT_LOG permission (Discord's audit log resource).
      if (!(this.serverRights(this.bot.id, serverId) & (VIEW_AUDIT_LOG | ADMINISTRATOR))) return this.json({ message: "Missing Permissions", code: 50013 }, 403);
      // Newest first, `limit` entries a page (50 unless asked, at most 100), those before `before` when it is given.
      const type = Number(u.searchParams.get("action_type") ?? 0);
      const limit = Math.min(100, Number(u.searchParams.get("limit") ?? 50));
      const before = u.searchParams.get("before");
      const entries = this.audit.filter((e) => (e.guild_id ?? this.guild.id) === serverId && (!type || e.action_type === type) && (!before || BigInt(e.id) < BigInt(before)));
      return this.json({ audit_log_entries: entries.slice(0, limit), users: [] });
    }
    if ((m = p.match(/^\/channels\/(\d+)$/)) && (req.method === "GET" || req.method === "PATCH" || req.method === "DELETE")) {
      const c = this.channels.get(m[1]!);
      if (!c) return this.json({ message: "Unknown Channel", code: 10003 }, 404);
      // A channel the bot may not view is no channel it may read or change.
      if (!this.visible(c)) return this.json({ message: "Missing Access", code: 50001 }, 403);
      if (req.method === "GET") return this.json(c);
      // Delete Channel and Modify Channel require Manage Channels (Discord's channel resource).
      if (!(this.effective(c.id, this.bot.id) & ((1n << 4n) | ADMINISTRATOR))) return this.json({ message: "Missing Permissions", code: 50013 }, 403);
      if (req.method === "DELETE") { this.removeChannel(c.id); return this.json(c); }
      if (this.failingChannelEdits > 0) { this.failingChannelEdits--; return this.json({ message: "Service Unavailable" }, 503); }
      if (body.name !== undefined) c.name = body.name;
      if (body.parent_id && body.parent_id !== c.parent_id && this.full(body.parent_id)) return this.json(CATEGORY_FULL, 400);
      if (body.parent_id && this.channels.get(body.parent_id)?.guild_id !== c.guild_id) return this.json({ message: "Invalid parent", code: 50035 }, 400);
      if (body.parent_id !== undefined) c.parent_id = body.parent_id;
      return this.json(c);
    }
    if ((m = p.match(/^\/channels\/(\d+)\/permissions\/(\d+)$/)) && req.method === "DELETE") {
      const c = this.channels.get(m[1]!)!;
      c.permission_overwrites = c.permission_overwrites.filter((o) => o.id !== m![2]);
      return new Response(null, { status: 204 });
    }
    if ((m = p.match(/^\/guilds\/(\d+)\/channels$/))) {
      // Every channel the bot may view; the others are left out (Discord's guild resource, Get Guild Channels).
      if (req.method === "GET" && this.failingLists > 0) { this.failingLists--; return this.json({ message: "Service Unavailable", code: 0 }, 503); }
      if (req.method === "GET") return this.json([...this.channels.values()].filter((c) => c.guild_id === serverId && this.visible(c)));
      if (body.parent_id && this.channels.get(body.parent_id)?.guild_id !== serverId) return this.json({ message: "Invalid parent", code: 50035 }, 400);
      if (body.parent_id && this.full(body.parent_id)) return this.json(CATEGORY_FULL, 400);
      const fail = this.failingChannels;
      if (fail && fail.times > 0 && fail.status !== 0) { fail.times--; return this.json({ message: "Service Unavailable" }, fail.status); }
      // Create Guild Channel requires Manage Channels; explicit overwrites also require Manage Roles.
      const guildRights = this.serverRights(this.bot.id, serverId);
      if (!(guildRights & ADMINISTRATOR)) {
        if (!(guildRights & (1n << 4n))) return this.json({ message: "Missing Permissions", code: 50013 }, 403);
        if (body.permission_overwrites?.length && (!(guildRights & MANAGE_ROLES) || body.permission_overwrites.some((o: any) => (BigInt(o.allow ?? 0) | BigInt(o.deny ?? 0)) & ~guildRights))) return this.json({ message: "Missing Permissions", code: 50013 }, 403);
      }
      const c = this.channel(body.name, body.type ?? 0, body.parent_id ?? null, this.bot.id, serverId);
      this.audit[0]!.reason = decodeURIComponent(req.headers.get("X-Audit-Log-Reason") ?? "");
      c.permission_overwrites = (body.permission_overwrites ?? []).map((o: any) => ({ id: o.id, type: o.type, allow: String(o.allow ?? "0"), deny: String(o.deny ?? "0") }));
      // Creation is atomic, including its permissions, even when the response is lost.
      if (fail && fail.times > 0 && fail.status === 0) { fail.times--; return this.json({ message: "upstream connect error or disconnect/reset before headers" }, 502); }
      return this.json(c, 201);
    }
    if ((m = p.match(/^\/channels\/\d+\/messages\/pins\/(\d+)$/)) && req.method === "PUT") { this.pins.push(m[1]!); return new Response(null, { status: 204 }); }
    if ((m = p.match(/^\/channels\/(\d+)\/permissions\/(\d+)$/)) && req.method === "PUT") {
      if (this.failingOverwrites > 0) { this.failingOverwrites--; return this.json({ message: "Service Unavailable" }, 503); }
      const c = this.channels.get(m[1]!)!;
      // "Only permissions your bot has in the guild or parent channel (if applicable) can be allowed/denied (unless
      // your bot has a MANAGE_ROLES overwrite in the channel)" (Discord's channel resource, Edit Channel Permissions).
      // Both readings of unchanged bits are exercised; the explicit Manage Roles exception applies to both.
      const mine = this.servers.get(c.guild_id)!.members.get(this.bot.id) ?? [];
      if (!(this.effective(c.id, this.bot.id) & (MANAGE_ROLES | ADMINISTRATOR))) return this.json({ message: "Missing Permissions", code: 50013 }, 403);
      const manages = !!(this.effective(c.id, this.bot.id) & MANAGE_ROLES) && c.permission_overwrites.some((o) => (o.id === c.guild_id || o.id === this.bot.id || mine.includes(o.id)) && BigInt(o.allow) & MANAGE_ROLES);
      const has = this.serverRights(this.bot.id, c.guild_id) | (c.parent_id ? this.effective(c.parent_id, this.bot.id) : 0n);
      const was = c.permission_overwrites.find((o) => o.id === m![2]);
      const added = (BigInt(body.allow ?? 0) & ~BigInt(was?.allow ?? 0)) | (BigInt(body.deny ?? 0) & ~BigInt(was?.deny ?? 0));
      if (!manages && !(has & ADMINISTRATOR) && (this.strictOverwriteBits ? BigInt(body.allow ?? 0) | BigInt(body.deny ?? 0) : added) & ~has) return this.json({ message: "Missing Permissions", code: 50013 }, 403);
      c.permission_overwrites = c.permission_overwrites.filter((o) => o.id !== m![2]).concat({ id: m[2]!, type: body.type, allow: String(body.allow), deny: String(body.deny) });
      return new Response(null, { status: 204 });
    }
    if ((m = p.match(/^\/channels\/(\d+)\/typing$/))) return new Response(null, { status: 204 });
    if (p === "/gateway/bot" && this.holdGateway) await this.holdGateway;
    if (p === "/gateway/bot") return this.json({ url: `ws://127.0.0.1:${this.server.port}/gateway`, shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 0, max_concurrency: 1 } });
    if ((m = p.match(/^\/interactions\/(\d+)\/([^/]+)\/callback$/)) && req.method === "POST") {
      if (!this.waitingPresses.has(m[1]!) || this.waitingPresses.get(m[1]!)!.expires <= this.now().getTime() || m[2] !== `interaction-token-${m[1]}`) return this.json({ message: "Unknown interaction", code: 10062 }, 404);
      this.interactions.set(m[1]!, body);
      // UPDATE_MESSAGE edits the message the pressed button is under.
      const under = body.type === 7 ? this.messages.find((x) => x.id === this.pressedUnder.get(m![1]!)) : undefined;
      if (under && body.data?.components) under.components = body.data.components;
      this.waitingPresses.get(m[1]!)!.resolve();
      return new Response(null, { status: 204 });
    }
    if ((m = p.match(/^\/webhooks\/(\d+)\/interaction-token-(\d+)$/)) && req.method === "POST") {
      if (m[1] !== this.application.id || !this.interactions.has(m[2]!)) return this.json({ message: "Unknown interaction" }, 404);
      this.followups.push(body);
      return this.json({ id: this.id() });
    }
    if ((m = p.match(/^\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)\/@me$/))) {
      const x = this.messages.find((y) => y.id === m![2] && y.channel_id === m![1]);
      if (!x) return this.json({ message: "Unknown Message", code: 10008 }, 404);
      const emoji = decodeURIComponent(m[3]!);
      // An emoji no one reacted with yet needs Add Reactions (Discord's message resource, Create Reaction).
      if (req.method === "PUT" && !x.reactions?.includes(emoji) && !(this.effective(m[1]!, this.bot.id) & (1n << 6n))) return this.json({ message: "Missing Permissions", code: 50013 }, 403);
      x.reactions = (x.reactions ?? []).filter((r) => r !== emoji).concat(req.method === "PUT" ? [emoji] : []);
      return new Response(null, { status: 204 });
    }
    if ((m = p.match(/^\/channels\/(\d+)\/messages\/(\d+)$/)) && req.method === "PATCH") {
      const x = this.messages.find((y) => y.id === m![2] && y.channel_id === m![1] && y.author.id === this.bot.id);
      if (!x) return this.json({ message: "Unknown Message", code: 10008 }, 404);
      if (this.failingEdits > 0) { this.failingEdits--; return this.json({ message: "Service Unavailable", code: 0 }, 503); }
      if (this.failing && this.failing.times > 0 && (!this.failing.channel || this.failing.channel === m[1])) {
        this.failing.times--;
        return this.json({ message: this.failing.message ?? "Service Unavailable", code: 0 }, this.failing.status);
      }
      if (typeof body.content === "string") { if (body.content.length > 2000) return this.json({ message: "Invalid Form Body", code: 50035 }, 400); x.content = body.content; }
      if (Array.isArray(body.components)) x.components = body.components;
      if (Array.isArray(body.embeds)) { if (body.embeds.some((e: { description: string }) => e.description.length > 4096)) return this.json({ message: "Invalid Form Body", code: 50035 }, 400); x.embeds = body.embeds; }
      x.edited_timestamp = this.now().toISOString();
      this.edits.push({ id: x.id, content: x.content, components: x.components ?? [] });
      return this.json(this.shown(x));
    }
    if ((m = p.match(/^\/channels\/(\d+)\/messages\/(\d+)$/)) && req.method === "DELETE") {
      if (this.failingDeletes > 0) { this.failingDeletes--; return this.json({ message: "Service Unavailable", code: 0 }, 503); }
      const before = this.messages.length;
      this.messages = this.messages.filter((y) => !(y.id === m![2] && y.channel_id === m![1]));
      return before === this.messages.length ? this.json({ message: "Unknown Message", code: 10008 }, 404) : new Response(null, { status: 204 });
    }
    if ((m = p.match(/^\/channels\/(\d+)\/messages\/(\d+)$/))) {
      if (this.messageFetchFails > 0) { this.messageFetchFails--; return this.json({ message: "Service Unavailable", code: 0 }, 503); }
      const x = this.messages.find((y) => y.id === m![2] && y.channel_id === m![1]);
      return x ? this.json(this.shown(x)) : this.json({ message: "Unknown Message", code: 10008 }, 404);
    }
    if ((m = p.match(/^\/channels\/(\d+)\/messages$/))) {
      const channel = m[1]!;
      if (!this.channels.has(channel)) return this.json({ message: "Unknown Channel", code: 10003 }, 404);
      if (req.method === "GET") {
        const held = this.heldReads.get(channel);
        if (held) await held;
        const after = u.searchParams.get("after");
        const limit = Number(u.searchParams.get("limit") ?? 50);
        const mine = this.messages.filter((x) => x.channel_id === channel && (!after || BigInt(x.id) > BigInt(after)));
        // With `after`, the page is the oldest `limit` after it; either way Discord returns it newest first.
        const page = after ? mine.slice(0, limit) : mine.slice(-limit);
        return this.json(page.reverse().map((x) => this.shown(x)));
      }
      if (this.onPost) await this.onPost(channel, body.content);
      if (this.failing && this.failing.times > 0 && (!this.failing.channel || this.failing.channel === channel)) {
        this.failing.times--;
        return this.json({ message: this.failing.message ?? "Service Unavailable", code: 0 }, this.failing.status);
      }
      if (typeof body.content !== "string" || body.content.length > 2000) return this.json({ message: "Invalid Form Body", code: 50035 }, 400);
      if (!body.content && !body.uploads?.length) return this.json({ message: "Cannot send an empty message", code: 50006 }, 400);
      const posted: FakeMessage = {
        id: this.id(), channel_id: channel, type: 0, author: this.bot, content: body.content, timestamp: this.now().toISOString(), edited_timestamp: null,
        flags: body.flags ?? 0, attachments: [], ...(body.uploads?.length ? { posted: body.uploads } : {}),
        ...(Array.isArray(body.components) ? { components: body.components } : {}), ...(Array.isArray(body.embeds) ? { embeds: body.embeds } : {}),
      };
      this.messages.push(posted);
      return this.json(this.shown(posted));
    }
    return this.json({ message: "404: Not Found", code: 0 }, 404);
  }
}

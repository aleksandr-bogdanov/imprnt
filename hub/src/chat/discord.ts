import { systemClock, type Clock } from "../clock.ts";
import type { Log } from "../log.ts";
import { line } from "../text/catalog.ts";
import { forGood, HUB_LINES, LIMITS, PlatformError, type Button, type Done, type ChatApp, type Incoming, type IncomingFile, type Missing, type Posted, type Press, type Read, type Replied, type Right, type Shape, type Upload } from "./app.ts";

// Discord through its REST API with fetch. A channel's new messages come from Get Channel Messages with `after`, which
// Discord returns newest first, at most 100 a page (MS29). Button presses alone come over Discord's gateway, a WebSocket
// that carries interactions only: Identify names no intent, and INTERACTION_CREATE is sent with none (Discord's
// gateway topic: "Any events not listed means it's not associated with an intent").

/**
 * The rights the Hub needs in each channel it uses, as Discord's permission bits (Discord's permissions topic).
 */
const VIEW_RIGHT: [Right, bigint] = ["view", 1n << 10n];
const CHANNEL_RIGHTS: [Right, bigint][] = [
  VIEW_RIGHT,
  ["send", 1n << 11n],
  ["history", 1n << 16n],
  ["files", 1n << 15n],
];
/**
 * The rights it needs to make chats, move them and set who writes in archived ones (IH28): on the server, and in
 * effect in each folder and channel it does that in, where an overwrite may take them away (Discord's permissions
 * topic; Manage Roles in a channel's overwrites is its Manage Permissions).
 */
const SERVER_RIGHTS: [Right, bigint][] = [
  ["channels", 1n << 4n],
  ["roles", 1n << 28n],
];
/**
 * The rights it needs on the server alone: View Audit Log, which Get Guild Audit Log requires (Discord's audit log
 * resource), to find who made a channel by hand (CH09).
 */
const GUILD_RIGHTS: [Right, bigint][] = [["audit", 1n << 7n]];
/**
 * The rights in threads and to react that an archived chat grants the bot in its own overwrite, as it denies them to everyone else (IH28):
 * on the server, since Discord lets a bot allow or deny only permissions it has in the guild or the parent channel
 * (Discord's channel resource, Edit Channel Permissions), with its Manage Roles overwrite exception.
 */
const THREAD_RIGHTS: [Right, bigint][] = [
  ["threadsPublic", 1n << 35n],
  ["threadsPrivate", 1n << 36n],
  ["threadsSend", 1n << 38n],
  ["reactions", 1n << 6n],
];
const ADMINISTRATOR = 1n << 3n;
/**
 * The application flags that let a bot read what a message says and the files it holds: without one, Discord hands
 * every message with its content and attachments empty (Discord's application flags; message object).
 */
const MESSAGE_CONTENT = (1 << 18) | (1 << 19);
const DISCORD_EPOCH = 1_420_070_400_000n;
/** Discord's JSON error code for a request whose fields it refuses, such as content over 2000 characters: the same request is refused every time. */
const INVALID_FORM_BODY = 50035;
const REPLY = 19;
export const VIEW_CHANNEL = 1n << 10n;
export const SEND_MESSAGES = 1n << 11n;
/** Writing in a thread and making one, which an archived chat denies as it denies a message (IH28). */
export const WRITE_BITS = SEND_MESSAGES | (1n << 38n) | (1n << 35n) | (1n << 36n) | (1n << 6n);
export const CATEGORY = 4;
export const TEXT_CHANNEL = 0;
/** IS_VOICE_MESSAGE, the flag Discord sets on a message that is a voice message recorded in the app (Discord's message resource: message flags); an audio file sent as a file has no such flag, and only a voice note is transcribed (VN30). */
const IS_VOICE_MESSAGE = 1 << 13;
const PAGE = 100;
/** Where Discord keeps a sticker's file, and the file type of each sticker format (Discord's reference: image formatting). */
const CDN = "https://media.discordapp.net";
const STICKER_TYPE: Record<number, string> = { 1: "png", 2: "png", 3: "json", 4: "gif" };

export interface DiscordChannel { guild_id?: string; id: string; name: string; type: number; parent_id?: string | null; permission_overwrites?: { id: string; type: number; allow: string; deny: string }[]; last_message_id?: string | null }

/**
 * The id just before every id Discord gives from a moment on, which a read takes as `after` to start there: an id is
 * its time since Discord's epoch, shifted 22 bits (Discord's reference: snowflakes).
 */
export const snowflakeAt = (at: Date) => String(((BigInt(at.getTime()) - DISCORD_EPOCH) << 22n) - 1n);

/** A member's permissions in a channel, in the order Discord's permissions topic gives: @everyone, roles, then the member. */
export function effective(base: bigint, channel: DiscordChannel, everyone: string, member: string, roles: string[]): bigint {
  if (base & ADMINISTRATOR) return ~0n;
  const o = channel.permission_overwrites ?? [];
  let p = base;
  const all = o.find((x) => x.id === everyone);
  if (all) p = (p & ~BigInt(all.deny)) | BigInt(all.allow);
  let allow = 0n, deny = 0n;
  for (const x of o) if (x.type === 0 && roles.includes(x.id)) { allow |= BigInt(x.allow); deny |= BigInt(x.deny); }
  p = (p & ~deny) | allow;
  const own = o.find((x) => x.type === 1 && x.id === member);
  if (own) p = (p & ~BigInt(own.deny)) | BigInt(own.allow);
  return p;
}

export class Discord implements ChatApp {
  readonly platform = "discord" as const;
  readonly limit = LIMITS.discord.text;
  /** A bot fetches an attachment from Discord's CDN, which sets no size limit of its own for that. */
  readonly fetchLimit = null;
  /** The token as the store holds it now, read at each call, so a token changed on the Board is used next (SE14). */
  constructor(readonly api: string, private readonly held: string | (() => string), private clock: Clock = systemClock) {}
  private get token(): string { return typeof this.held === "string" ? this.held : this.held(); }

  /** A fake Discord on this machine (only ever with IMPRNT_HUB_FAKES=1) serves stickers too; the real one from its CDN. */
  private get cdn(): string { return this.api.startsWith("http://127.0.0.1:") ? new URL(this.api).origin : CDN; }

  private waitForLimits = true;

  /** The running Hub schedules retries itself; no platform wait may hold up lifecycle or job stopping. */
  useScheduler(clock: Clock): void { this.clock = clock; this.waitForLimits = false; }

  private buckets = new Map<string, string>();
  private waits = new Map<string, number>();
  private calls = new Map<string, Promise<unknown>>();
  private globalWait = 0;
  private ending = new AbortController();

  /** End pending requests and rate-limit waits with the runtime. */
  close(): void { this.ending.abort(); this.reading.clear(); this.auditBefore.clear(); }

  private pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const finish = () => { stop(); signal.removeEventListener("abort", cancel); resolve(); };
      const cancel = () => { stop(); signal.removeEventListener("abort", cancel); reject(signal.reason); };
      const stop = this.clock.every(ms, finish);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  private async call(method: string, path: string, body?: unknown, signal?: AbortSignal, wait = this.waitForLimits, reason?: string): Promise<any> {
    signal = signal ? AbortSignal.any([signal, this.ending.signal]) : this.ending.signal;
    // Buckets can span routes, but Discord excludes the top-level resource from the bucket hash.
    const parts = path.split("?")[0]!.split("/");
    const major = ["channels", "guilds", "webhooks"].includes(parts[1]!) ? `${parts[1]}/${parts[2]}` : "";
    const route = `${method} ${parts.map((p, i) => i > 2 && /^\d+$/.test(p) ? ":id" : p).join("/")}`;
    const previous = this.calls.get(route) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      for (;;) {
        signal.throwIfAborted();
        const key = () => this.buckets.get(route) ?? route;
        const delay = Math.max(path.startsWith("/interactions/") ? 0 : this.globalWait, this.waits.get(key()) ?? 0) - this.clock.now().getTime();
        if (delay > 0) {
          if (!wait) throw new RateLimited(new Date(this.clock.now().getTime() + delay), false);
          await this.pause(delay, signal); continue;
        }
        const form = body instanceof FormData;
        const r = await fetch(`${this.api}${path}`, {
          method,
          headers: { Authorization: `Bot ${this.token}`, ...(reason ? { "X-Audit-Log-Reason": encodeURIComponent(reason) } : {}), ...(body === undefined || form ? {} : { "Content-Type": "application/json" }) },
          ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }), signal,
        });
        const text = await r.text();
        let data: any;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        const now = this.clock.now().getTime();
        const bucket = r.headers.get("X-RateLimit-Bucket");
        if (bucket) this.buckets.set(route, `${major}:${bucket}`);
        const seconds = (value: unknown) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n * 1000 : 0; };
        const reset = r.headers.has("X-RateLimit-Reset-After") ? seconds(r.headers.get("X-RateLimit-Reset-After"))
          : Math.max(0, seconds(r.headers.get("X-RateLimit-Reset")) - now);
        if (r.headers.get("X-RateLimit-Remaining") === "0" && reset > 0) this.waits.set(key(), Math.max(this.waits.get(key()) ?? 0, now + reset));
        if (r.status === 429) {
          const waitMs = Math.max(seconds(data?.retry_after), seconds(r.headers.get("Retry-After")), reset);
          if (waitMs > 0) {
            if (data?.global || r.headers.get("X-RateLimit-Global") === "true" || r.headers.get("X-RateLimit-Scope") === "global") this.globalWait = Math.max(this.globalWait, now + waitMs);
            else this.waits.set(key(), Math.max(this.waits.get(key()) ?? 0, now + waitMs));
            if (!wait) throw new RateLimited(new Date(now + waitMs), true, String(data?.message ?? text));
            continue;
          }
        }
        if (!r.ok) throw new PlatformError(r.status, String(data?.message ?? text), typeof data?.code === "number" ? data.code : null, data?.errors ? JSON.stringify(data.errors) : "");
        return data;
      }
    });
    this.calls.set(route, next);
    try { return await next; } finally { if (this.calls.get(route) === next) this.calls.delete(route); }
  }

  /**
   * A channel's messages after `cursor`, oldest first: a chat's read starts where it was registered, so after any time
   * away each page is read until one comes back short and none is lost (MS27). A reply comes with the message it
   * answers, fetched when Discord left it out (MS31).
   */
  private reading = new Map<string, { cursor: string; after: string; all: any[]; complete: boolean; messages: Incoming[] }>();

  async read(place: string | null, cursor: string | null, opts: { signal?: AbortSignal } = {}): Promise<Read> {
    if (!place || cursor === null) return { messages: [], cursor };
    let read = this.reading.get(place);
    if (!read || read.cursor !== cursor) {
      read = { cursor, after: cursor, all: [], complete: false, messages: [] };
      this.reading.set(place, read);
    }
    try {
      const me = await this.myId();
      while (!read.complete) {
        const page = await this.call("GET", `/channels/${place}/messages?limit=${PAGE}&after=${read.after}`, undefined, opts.signal) as any[];
        read.all.push(...page);
        read.after = page.reduce((max, m) => (BigInt(m.id) > BigInt(max) ? m.id : max), read.after);
        read.complete = page.length < PAGE;
      }
      read.all.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
      for (const m of read.all.slice(read.messages.length)) {
        // Missing references must finish too before intake advances its cursor (MS31).
        let original = m.referenced_message;
        if (m.type === REPLY && original === undefined && m.message_reference?.message_id) {
          original = await this.call("GET", `/channels/${m.message_reference.channel_id ?? place}/messages/${m.message_reference.message_id}`, undefined, opts.signal)
            .catch((e) => { if (e instanceof PlatformError && e.status === 404) return null; throw e; });
        }
        read.messages.push(toIncoming(m, place, me, original ? repliedOf(original, place, me, this.cdn) : null, this.cdn));
      }
      this.reading.delete(place);
      return { messages: read.messages, cursor: read.after };
    } catch (e) {
      // A scheduler deferral keeps completed pages and references. Other failures restart from the stored cursor.
      if (!(e instanceof RateLimited)) this.reading.delete(place);
      throw e;
    }
  }

  private meCache: string | null = null;
  private async myId(): Promise<string> {
    this.meCache ??= (await this.call("GET", "/users/@me")).id as string;
    return this.meCache;
  }

  async post(place: string, text: string, opts: Shape = {}): Promise<Posted> {
    // SUPPRESS_NOTIFICATIONS, the one message flag a new message may set (Discord's message resource, message flags).
    return await this.sent(() => this.call("POST", `/channels/${place}/messages`, { ...this.body(text, opts), allowed_mentions: { parse: [] }, ...(opts.silent ? { flags: 4096 } : {}) }, undefined, false));
  }

  /** Edit Message: its content and its components, an empty list removing every button (Discord's message resource). */
  async edit(place: string, id: string, text: string, opts: Shape = {}): Promise<Posted> {
    return await this.sent(() => this.call("PATCH", `/channels/${place}/messages/${id}`, { ...this.body(text, opts), components: components(opts.buttons ?? []), allowed_mentions: { parse: [] } }, undefined, false), true);
  }

  private body(text: string, opts: Shape): Record<string, unknown> {
    const cut = opts.strip ? text.indexOf("\n") : -1, first = cut < 0 ? text : text.slice(0, cut);
    const boxes = [...(cut < 0 ? [] : [{ description: text.slice(cut + 1), color: AMBER }]), ...(opts.quoted ? [{ description: opts.quoted }] : [])];
    return { content: discordContent(first, opts), ...(opts.buttons?.length ? { components: components(opts.buttons) } : {}),
      // An embed is the only box a message has, and holds 4096 characters beside the 2000 of the content (Discord's message resource: embed limits).
      ...(opts.quoted === undefined && opts.strip === undefined ? {} : { embeds: boxes }) };
  }

  async pin(place: string, id: string): Promise<void> { await this.call("PUT", `/channels/${place}/messages/pins/${id}`).catch(() => {}); }

  async remove(place: string, id: string): Promise<Done> {
    try { await this.call("DELETE", `/channels/${place}/messages/${id}`, undefined, undefined, false); return "done"; } catch (e) {
      if (e instanceof RateLimited) return e.posted();
      // Unknown Message: it is gone already.
      return e instanceof PlatformError && e.status === 404 ? "done" : forGood(e) ? "refused" : "failed";
    }
  }

  /** Delete Own Reaction, the emoji URL-encoded (Discord's message resource). */
  async unreact(place: string, id: string, emoji: string): Promise<Done> {
    try { await this.call("DELETE", `/channels/${place}/messages/${id}/reactions/${encodeURIComponent(emoji)}/@me`, undefined, undefined, false); return "done"; } catch (e) {
      return e instanceof RateLimited ? e.posted() : forGood(e) ? "refused" : "failed";
    }
  }

  /**
   * Create Interaction Response, within the 3 seconds Discord gives (Discord's interactions topic, receiving and
   * responding): DEFERRED_UPDATE_MESSAGE (6) takes the press and changes nothing, the message being edited from the
   * store afterwards; CHANNEL_MESSAGE_WITH_SOURCE (4) with the EPHEMERAL flag (64) is a note only the presser sees.
   */
  private readonly acknowledged = new WeakSet<Press>();
  async answerPress(press: Press, note?: string): Promise<void> {
    if (this.acknowledged.has(press)) {
      if (note !== undefined && press.application) await this.call("POST", `/webhooks/${press.application}/${press.token}`, { content: note, flags: 64, allowed_mentions: { parse: [] } }).catch(() => {});
      return;
    }
    const body = note === undefined ? { type: 6 } : { type: 4, data: { content: note, flags: 64, allowed_mentions: { parse: [] } } };
    await this.call("POST", `/interactions/${press.id}/${press.token}/callback`, body);
    this.acknowledged.add(press);
  }

  /** UPDATE_MESSAGE (7) edits the message in the answer itself, so the person sees the press land whatever the Hub is busy with. The pressed button gets no longer label, which would wrap its row and move the chat. */
  async takePress(press: Press): Promise<void> {
    const rows = (press.components ?? []).map((row: any) => ({ ...row, components: (row.components ?? []).map((b: any) => ({ ...b, disabled: true, ...(b.type === 3 && (b.options ?? []).some((o: any) => o.value === press.data) ? { placeholder: line("buttonWorking") } : [press.data, BOX + press.data].includes(b.custom_id) ? { label: line("buttonPressed") } : {}) })) }));
    if (!rows.length) { await this.answerPress(press); return; }
    await this.call("POST", `/interactions/${press.id}/${press.token}/callback`, { type: 7, data: { components: rows } });
    this.acknowledged.add(press);
  }

  /** MODAL (9): the box to write in, titled as its button (Discord's interactions reference: modal, text input). */
  private async openBox(d: any): Promise<void> {
    const id = String(d.data.custom_id), button = (d.message?.components ?? []).flatMap((r: any) => r.components ?? []).find((b: any) => b.custom_id === id);
    await this.call("POST", `/interactions/${d.id}/${d.token}/callback`, { type: 9, data: { custom_id: id.slice(BOX.length), title: String(button?.label ?? "").slice(0, 45),
      components: [{ type: 1, components: [{ type: 4, custom_id: "said", style: 2, label: line("boxSay"), required: true, max_length: 1500 }] }] } });
  }

  async givePressBack(press: Press): Promise<void> {
    if (press.components?.length) await this.call("PATCH", `/channels/${press.place}/messages/${press.message}`, { components: press.components });
  }

  private gatewaySession: { id: string; url: string; token: string } | null = null;
  private sequence: number | null = null;

  /**
   * Holds the gateway open for button presses, on the Hub's clock: Get Gateway Bot for its address, Hello's heartbeat
   * interval, Identify with no intent, a Heartbeat with the last sequence every interval, and Resume on a new socket
   * with READY's session id and resume URL. Only an invalid session starts over. A heartbeat whose ACK has not come
   * by the next one is a dead connection: it is closed with a code other than
   * 1000 or 1001 and opened again (Discord's gateway topic, sending heartbeats). Each MESSAGE_COMPONENT interaction
   * (type 3) goes to `onPress`. Once stopped, nothing opens, also when the address comes back after the stop.
   */
  listen(clock: Clock, onPress: (p: Press) => Promise<void>): { stop(): void } {
    let socket: WebSocket | null = null;
    let beat: (() => void) | null = null;
    let retry: (() => void) | null = null;
    let stopped = false;
    const lookup = new AbortController();
    const forget = () => { this.gatewaySession = null; this.sequence = null; };
    if (this.gatewaySession?.token !== this.token) forget();
    const again = () => {
      beat?.(); beat = null;
      if (stopped || retry) return;
      retry = clock.every(5000, () => { retry?.(); retry = null; void open(); });
    };
    const open = async () => {
      if (stopped) return;
      let url: string;
      try { url = this.gatewaySession?.url ?? String((await this.call("GET", "/gateway/bot", undefined, lookup.signal)).url); } catch { again(); return; }
      if (stopped) return;
      const ws = new WebSocket(`${url}${url.includes("?") ? "&" : "?"}v=10&encoding=json`);
      socket = ws;
      let acked = true;
      // A connection given up is replaced at once, without waiting for a dead peer to answer the close.
      const drop = () => { try { ws.close(4000); } catch { /* closing already */ } if (socket === ws) { socket = null; again(); } };
      ws.onmessage = (ev) => {
        if (stopped || socket !== ws) return;
        let m: { op?: number; s?: number | null; t?: string; d?: any };
        try { m = JSON.parse(String(ev.data)); } catch { return; }
        if (typeof m.s === "number") this.sequence = m.s;
        if (m.op === 10) {
          beat?.();
          acked = true;
          beat = clock.every(Number(m.d?.heartbeat_interval ?? 41_250), () => {
            if (!acked) { drop(); return; }
            acked = false;
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 1, d: this.sequence }));
          });
          if (this.gatewaySession && this.sequence !== null) ws.send(JSON.stringify({ op: 6, d: { token: this.token, session_id: this.gatewaySession.id, seq: this.sequence } }));
          else ws.send(JSON.stringify({ op: 2, d: { token: this.token, intents: 0, properties: { os: process.platform, browser: "imprnt-hub", device: "imprnt-hub" } } }));
        } else if (m.op === 11) {
          acked = true;
        } else if (m.op === 1) {
          ws.send(JSON.stringify({ op: 1, d: this.sequence }));
        } else if (m.op === 7 || m.op === 9) {
          if (m.op === 9 && m.d !== true) forget();
          drop();
          // Reconnect asks for an immediate resume; Invalid Session keeps the backoff.
          if (m.op === 7) { retry?.(); retry = null; void open(); }
        } else if (m.op === 0 && m.t === "READY") {
          this.gatewaySession = { id: String(m.d.session_id), url: String(m.d.resume_gateway_url), token: this.token };
        } else if (m.op === 0 && m.t === "INTERACTION_CREATE" && m.d?.type === 3 && String(m.d.data?.custom_id).startsWith(BOX)) {
          void this.openBox(m.d).catch(() => {});
        } else if (m.op === 0 && m.t === "INTERACTION_CREATE" && (m.d?.type === 3 || m.d?.type === 5)) {
          // Type 5 is what was written in a box: it comes with the message its button is under (Discord's interaction object).
          const d = m.d, said = d.type === 5 ? { said: String(d.data?.components?.[0]?.components?.[0]?.value ?? "") } : {};
          // `member` comes with a press in a server, `user` with one in a private chat (Discord's interaction object).
          const account = String(d.member?.user?.id ?? d.user?.id ?? "");
          void onPress({ id: String(d.id), token: String(d.token), application: String(d.application_id), place: String(d.channel_id ?? d.message?.channel_id ?? ""), message: String(d.message?.id ?? ""), account, data: String(d.data?.values?.[0] ?? d.data?.custom_id ?? ""), components: d.message?.components ?? [], ...said }).catch(() => {});
        }
      };
      ws.onclose = (event) => {
        if (socket !== ws) return;
        socket = null;
        if ([1000, 1001, 4007, 4009].includes(event.code)) forget();
        if ([4004, 4010, 4011, 4012, 4013, 4014].includes(event.code)) { stopped = true; beat?.(); return; }
        again();
      };
      ws.onerror = drop;
    };
    void open();
    return { stop() { stopped = true; lookup.abort(); beat?.(); retry?.(); socket?.close(4000); } };
  }

  /** A file of the Hub's own, a text too long to post, sent as any file a chat sends. */
  async postFile(place: string, name: string, text: string, line: string): Promise<Posted> {
    return await this.postUpload(place, { name, bytes: new TextEncoder().encode(text), photo: false }, line);
  }

  /** A file, as Create Message takes one: multipart, the file as files[0], the rest as payload_json; Discord shows a picture attachment as the picture itself. */
  async postUpload(place: string, file: Upload, caption: string): Promise<Posted> {
    const form = new FormData();
    form.set("payload_json", JSON.stringify({ content: caption, allowed_mentions: { parse: [] }, attachments: [{ id: 0, filename: file.name }] }));
    form.set("files[0]", new File([file.bytes], file.name));
    return await this.sent(() => this.call("POST", `/channels/${place}/messages`, form, undefined, false));
  }

  private async sent(send: () => Promise<any>, edit = false): Promise<Posted> {
    try {
      const m = await send();
      return { ok: true, id: String(m.id) };
    } catch (e) {
      if (e instanceof RateLimited) return e.posted();
      if (e instanceof PlatformError) return { ok: false, cause: `${e.status} ${e.said}`, unsure: e.status >= 500, ...(edit && e.status === 404 && (e.code === 10008 || e.code === 10003) ? { gone: true } : {}), ...(e.status === 400 && e.code === INVALID_FORM_BODY ? { refused: true } : {}) };
      // The request may have reached Discord before the connection broke.
      return { ok: false, cause: String((e as Error).message ?? e), unsure: true };
    }
  }

  async typing(place: string): Promise<void> {
    await this.call("POST", `/channels/${place}/typing`).catch(() => {});
  }

  /**
   * A file's bytes. Discord signs each file's address with an expiry, and a read of its message hands a new one
   * (Discord's reference: signed attachment CDN URLs), so a try after a failed one reads the message first.
   */
  async download(file: IncomingFile, opts: { signal?: AbortSignal; again?: boolean } = {}): Promise<Uint8Array> {
    let url = file.ref;
    if (opts.again && file.origin) {
      const [channel, message, attachment] = file.origin.split("/");
      const m = await this.call("GET", `/channels/${channel}/messages/${message}`, undefined, opts.signal);
      url = [...(m.attachments ?? []), ...snapshots(m).flatMap((s) => s.attachments ?? [])].find((a: any) => String(a.id) === attachment)?.url ?? url;
    }
    const r = await fetch(url, opts.signal ? { signal: opts.signal } : {});
    if (!r.ok) throw new PlatformError(r.status, await r.text());
    return new Uint8Array(await r.arrayBuffer());
  }

  /** Message Content is an application flag, independent of server membership (IH15). */
  async missingContent(): Promise<boolean> {
    const application = await this.call("GET", "/applications/@me") as { flags?: number };
    return !(Number(application.flags ?? 0) & MESSAGE_CONTENT);
  }

  /** Server, channel and Archive protection rights, using Discord’s effective overwrite rules (IH15 IH28). */
  async missingRights(places: string[], folders: string[] = [], guild?: string, archived: string[] = []): Promise<Missing[]> {
    const out: Missing[] = [];
    const guilds = await this.call("GET", "/users/@me/guilds") as { id: string; name: string }[];
    const g = guilds.find((x) => x.id === guild);
    if (!g) return [{ place: guild ?? line("platformDiscord"), rights: [...SERVER_RIGHTS, ...GUILD_RIGHTS, ...THREAD_RIGHTS, ...CHANNEL_RIGHTS].map(([r]) => r) }];
    const me = await this.myId();
    const roles = await this.call("GET", `/guilds/${g.id}/roles`) as { id: string; permissions: string }[];
    const member = await this.call("GET", `/guilds/${g.id}/members/${me}`) as { roles: string[] };
    let base = 0n;
    for (const r of roles) if (r.id === g.id || member.roles.includes(r.id)) base |= BigInt(r.permissions);
    const server = base & ADMINISTRATOR ? [] : [...SERVER_RIGHTS, ...GUILD_RIGHTS].filter(([, bit]) => !(base & bit)).map(([r]) => r);
    if (server.length) out.push({ place: g.name, rights: server, server: true });
    const channels = await this.channels(g.id);
    const where = [...places.map((place) => ({ place, needs: [...CHANNEL_RIGHTS, ...SERVER_RIGHTS] })), ...folders.map((place) => ({ place, needs: [VIEW_RIGHT, ...SERVER_RIGHTS] }))];
    for (const { place, needs } of where) {
      const c = channels.find((x) => x.id === place);
      // A category deleted by hand lacks no right: the archive that needs it says so itself (CH15). One hidden from the
      // bot is missing from the list too, and does lack them.
      if (!c && folders.includes(place) && await this.channel(place) === "deleted") continue;
      const has = c ? effective(base, c, g.id, me, member.roles) : 0n;
      let rights = needs.filter(([, bit]) => !(has & bit)).map(([r]) => r);
      // Each cause is said once (X35): a place the bot cannot view lacks View Channel, whatever else that hides, and a
      // place names only what its own overwrites take away, never a right the server itself lacks (IH15).
      if (rights.includes("view")) rights = ["view"];
      rights = rights.filter((r) => !server.includes(r));
      // A category is named as Discord shows it; one the bot cannot view is named by the Hub (IH15).
      if (rights.length) out.push({ place, rights, ...(c && folders.includes(place) ? { name: c.name } : {}) });
    }
    // Check the overwrites that protection actually needs. An already protected Archive needs no rewrite;
    // channels moved into it may use its permissions, or their own Manage Roles overwrite exception.
    const archives = channels.filter(c => archived.includes(c.id));
    const protectedAlready = (c: DiscordChannel) => {
      const o = c.permission_overwrites ?? [];
      const all = o.find(o => o.id === g.id), own = o.find(o => o.id === me);
      return (BigInt(all?.deny ?? 0) & WRITE_BITS) === WRITE_BITS &&
        (BigInt(own?.allow ?? 0) & (WRITE_BITS | VIEW_CHANNEL)) === (WRITE_BITS | VIEW_CHANNEL) &&
        !o.some(o => o.id !== me && (BigInt(o.allow) & WRITE_BITS) !== 0n);
    };
    const targets = archives.length ? archives.flatMap(archive => [...(!protectedAlready(archive) ? [archive] : []),
      ...channels.filter(c => places.includes(c.id) || c.parent_id === archive.id).map(c => ({ ...c, parent_id: archive.id }))])
      : [{ id: "", guild_id: g.id, name: g.name, type: 0 }];
    const missing = new Set<Right>();
    for (const c of targets) if (!protectedAlready(c)) for (const right of await this.overwriteRights(c, WRITE_BITS | VIEW_CHANNEL)) missing.add(right);
    for (const right of server) missing.delete(right);
    if (missing.size) out.push({ place: g.name, rights: [...missing], archive: true });
    return out;
  }

  /** Rights that Discord permits this channel's overwrites to allow or deny (Edit Channel Permissions). */
  private async overwriteScope(channel: DiscordChannel): Promise<{ has: bigint; manages: boolean; canManage: boolean; me: string }> {
    const guild = channel.guild_id!;
    const me = await this.myId();
    const roles = await this.call("GET", `/guilds/${guild}/roles`) as { id: string; permissions: string }[];
    const member = await this.call("GET", `/guilds/${guild}/members/${me}`) as { roles: string[] };
    let base = 0n;
    for (const r of roles) if (r.id === guild || member.roles.includes(r.id)) base |= BigInt(r.permissions);
    const parent = channel.parent_id ? await this.channel(channel.parent_id) : null;
    const has = base | (parent && typeof parent !== "string" ? effective(base, parent, guild, me, member.roles) : 0n);
    const overwrites = channel.permission_overwrites ?? [];
    const allowed = overwrites.some(o => (o.id === guild || o.id === me || member.roles.includes(o.id)) && (BigInt(o.allow) & (1n << 28n)) !== 0n);
    const manages = !!(base & ADMINISTRATOR) || (allowed && !!(effective(base, channel, guild, me, member.roles) & (1n << 28n)));
    return { has: base & ADMINISTRATOR ? ~0n : has, manages, canManage: !!(effective(base, channel, guild, me, member.roles) & (1n << 28n)), me };
  }

  async overwriteRights(channel: DiscordChannel, bits: bigint): Promise<Right[]> {
    const scope = await this.overwriteScope(channel);
    return scope.manages ? [] : [...CHANNEL_RIGHTS, ...SERVER_RIGHTS, ...THREAD_RIGHTS].filter(([, bit]) => !!(bits & bit) && !(scope.has & bit)).map(([r]) => r);
  }

  async me(): Promise<{ id: string } | null> {
    try { return { id: await this.myId() }; } catch (e) { if (e instanceof PlatformError && e.status === 401) return null; throw e; }
  }

  async profileName(account: string): Promise<string | null> {
    try {
      const u = await this.call("GET", `/users/${account}`);
      return (u.global_name || u.username || null) as string | null;
    } catch { return null; }
  }

  hubLine(text: string, lead?: string): string { return subtext(text, lead); }

  // ---- The install's steps on Discord (IH28 IH26) ----

  /** The named server, refused by Discord unless the bot has joined it. */
  async server(id: string): Promise<{ id: string; name: string }> {
    return await this.call("GET", `/guilds/${id}`);
  }

  async invite(server: string): Promise<string> {
    const application = await this.call("GET", "/applications/@me") as { id: string };
    const permissions = [...CHANNEL_RIGHTS, ...SERVER_RIGHTS, ...GUILD_RIGHTS, ...THREAD_RIGHTS].reduce((bits, [, bit]) => bits | bit, WRITE_BITS);
    return `https://discord.com/oauth2/authorize?client_id=${application.id}&scope=bot%20applications.commands&permissions=${permissions}&guild_id=${server}`;
  }

  async guilds(): Promise<{ id: string; name: string }[]> {
    return (await this.call("GET", "/users/@me/guilds")).map((g: any) => ({ id: g.id, name: g.name }));
  }

  /** A changed role or bot membership permits reconsidering a refused hand-made channel. */
  async permissionRevision(guild: string): Promise<string> {
    const roles = await this.call("GET", `/guilds/${guild}/roles`);
    const member = await this.call("GET", `/guilds/${guild}/members/${await this.myId()}`);
    return JSON.stringify([roles, member]);
  }

  async channels(guild: string): Promise<DiscordChannel[]> {
    return await this.call("GET", `/guilds/${guild}/channels`);
  }

  async makeChannel(body: Record<string, unknown>, guild: string, reason?: string): Promise<DiscordChannel> {
    return await this.call("POST", `/guilds/${guild}/channels`, body, undefined, this.waitForLimits, reason);
  }

  /** CH09: remove role and member exceptions before binding a channel made by hand; the channel as it is then. */
  async protectPersonalChannel(channel: DiscordChannel, guild: string, account: string): Promise<DiscordChannel> {
    const me = (await this.me())!.id;
    const overwrites = this.personalOverwrites(guild, account, me, channel.permission_overwrites);
    for (const o of overwrites) {
      const was = channel.permission_overwrites?.find(x => x.id === o.id && x.type === o.type);
      if (was?.allow === o.allow && was?.deny === o.deny) continue;
      await this.setOverwrite(channel.id, o.id, o.type, BigInt(o.allow), BigInt(o.deny));
    }
    return { ...channel, permission_overwrites: overwrites };
  }

  private personalOverwrites(guild: string, account: string, me: string, overwrites: DiscordChannel["permission_overwrites"] = []): NonNullable<DiscordChannel["permission_overwrites"]> {
    // View Channel gates history and threads too; privacy needs no optional thread-management grant.
    const bits = VIEW_CHANNEL | (1n << 11n);
    const history = 1n << 16n;
    const there = new Map(overwrites.map(o => [o.id, { ...o }]));
    for (const [id, type] of [[me, 1], [guild, 0], [account, 1]] as const) {
      if (!there.has(id)) there.set(id, { id, type, allow: "0", deny: "0" });
    }
    for (const o of there.values()) {
      const own = o.type === 1 && (o.id === account || o.id === me);
      const allow = BigInt(o.allow), deny = BigInt(o.deny);
      o.allow = String(own ? allow | bits | history : allow & ~bits);
      o.deny = String(own ? deny & ~(bits | history) : deny | bits);
    }
    // Keep the bot's access before removing any role grant it may currently rely on.
    return [...there.values()].sort((a, b) => Number(b.id === me) - Number(a.id === me));
  }

  async setOverwrite(channel: string, id: string, type: number, allow: bigint, deny: bigint): Promise<void> {
    const put = (who: string, kind: number, a: bigint, d: bigint) => this.call("PUT", `/channels/${channel}/permissions/${who}`, { type: kind, allow: String(a), deny: String(d) });
    try { await put(id, type, allow, deny); } catch (e) {
      if (!(e instanceof PlatformError) || e.status !== 403) throw e;
      const c = await this.channel(channel);
      if (typeof c === "string") throw e;
      const scope = await this.overwriteScope(c);
      const was = c.permission_overwrites?.find(o => o.id === id);
      const changed = (allow & ~BigInt(was?.allow ?? 0)) | (deny & ~BigInt(was?.deny ?? 0));
      const manage = 1n << 28n;
      // A strict server may reject unchanged bits set by its owner. Use Discord's explicit Manage Roles
      // overwrite exception only when we already hold that right and every changed bit; restore it afterwards.
      if (scope.manages || changed & ~scope.has || !(scope.has & manage) || !scope.canManage) throw e;
      const own = c.permission_overwrites?.find(o => o.id === scope.me);
      if (BigInt(own?.deny ?? 0) & manage) throw e;
      // The strict reading refuses submitted bits the bot lacks, so other such bits leave until the restore below.
      // View Channel always stays: without it every later write, the restore included, fails with Missing Access.
      const allowOwn = BigInt(own?.allow ?? 0);
      await put(scope.me, 1, (allowOwn & (scope.has | VIEW_CHANNEL)) | manage, BigInt(own?.deny ?? 0) & scope.has);
      let applied = false;
      try { await put(id, type, allow, deny); applied = true; }
      finally {
        if (id !== scope.me || !applied) {
          if (own) await put(scope.me, own.type, BigInt(own.allow), BigInt(own.deny));
          else await this.removeOverwrite(channel, scope.me);
        }
      }
    }
  }

  // ---- A chat's channel, made, moved, renamed and deleted (page 204) ----

  /** Delete Channel Permission: an overwrite the archive added goes again when the chat reopens (CH20). */
  async removeOverwrite(channel: string, id: string): Promise<void> {
    await this.call("DELETE", `/channels/${channel}/permissions/${id}`);
  }

  /**
   * Modify Channel: its folder or its name (Discord's channel resource). A move keeps the channel's own overwrites
   * (`lock_permissions` false), which the Hub sets itself.
   */
  async modifyChannel(channel: string, change: { parent?: string | null; name?: string }): Promise<DiscordChannel> {
    const body: Record<string, unknown> = {};
    if (change.parent !== undefined) { body.parent_id = change.parent; body.lock_permissions = false; }
    if (change.name !== undefined) body.name = change.name;
    return await this.call("PATCH", `/channels/${channel}`, body);
  }

  /** Delete Channel: the channel and its messages are gone (CH25); one Discord no longer knows is gone already. */
  async deleteChannel(channel: string): Promise<void> {
    try { await this.call("DELETE", `/channels/${channel}`); } catch (e) { if (!unknownChannel(e)) throw e; }
  }

  /**
   * One channel by its id (Get Channel): it, or "deleted" when Discord answers Unknown Channel (JSON error code 10003),
   * or "hidden" when the bot may not view it (403, Missing Access 50001). Get Guild Channels leaves out every channel
   * the bot cannot view, so a channel missing from that list is looked up here, and only Unknown Channel means it was
   * deleted (Discord's guild resource, Get Guild Channels; channel resource, Get Channel; opcodes and status codes).
   */
  async channel(id: string): Promise<DiscordChannel | "deleted" | "hidden"> {
    try { return await this.call("GET", `/channels/${id}`); } catch (e) {
      if (unknownChannel(e)) return "deleted";
      if (e instanceof PlatformError && e.status === 403) return "hidden";
      throw e;
    }
  }

  /**
   * Who made a channel by hand: the guild's audit log entry of CHANNEL_CREATE (action type 10) for it, whose user made
   * it; null when the log does not say. The log comes newest first, at most 100 entries a page, and each next page is
   * the entries before the last one read, until the channel's entry is found or the entries end (Discord's audit log
   * resource, Get Guild Audit Log: before, limit).
   */
  private auditBefore = new Map<string, string>();

  /** A creation request's audit reason survives a lost response and a channel becoming hidden or renamed. */
  async createdChannel(guild: string, reason: string): Promise<string | null> {
    if (!reason) return null;
    const me = await this.myId();
    let before = this.auditBefore.get(reason) ?? "";
    for (;;) {
      const log = await this.call("GET", `/guilds/${guild}/audit-logs?action_type=10&limit=${PAGE}${before}`) as { audit_log_entries: { id: string; user_id?: string; target_id?: string; reason?: string }[] };
      const entries = log.audit_log_entries;
      const found = entries.find(e => e.reason === reason && e.user_id === me);
      if (found || entries.length < PAGE) {
        this.auditBefore.delete(reason);
        return found?.target_id ?? null;
      }
      before = `&before=${entries.at(-1)!.id}`;
      this.auditBefore.set(reason, before);
    }
  }

  async madeBy(channel: string, guild: string): Promise<string | null> {
    let before = this.auditBefore.get(channel) ?? "";
    try {
      for (;;) {
        const log = await this.call("GET", `/guilds/${guild}/audit-logs?action_type=10&limit=${PAGE}${before}`) as { audit_log_entries?: { id: string; target_id?: string; user_id?: string }[] };
        const entries = log.audit_log_entries ?? [];
        const found = entries.find((e) => e.target_id === channel);
        if (found || entries.length < PAGE) {
          this.auditBefore.delete(channel);
          return found?.user_id ?? null;
        }
        before = `&before=${entries.at(-1)!.id}`;
        this.auditBefore.set(channel, before);
      }
    } catch (e) {
      if (!(e instanceof RateLimited)) this.auditBefore.delete(channel);
      throw e;
    }
  }
}

/** A move or a creation into a category that holds 50 channels already, those the bot cannot view included. */
export const categoryFull = (e: unknown) => e instanceof PlatformError && e.status === 400 && e.detail.includes("CHANNEL_PARENT_MAX_CHANNELS");

/** Discord's Unknown Channel: the channel is deleted (JSON error code 10003). */
const unknownChannel = (e: unknown) => e instanceof PlatformError && e.code === 10003;

const subtext = HUB_LINES.discord;
/** How the id of a button that opens a box to write in starts. */
const BOX = "box:";
const AMBER = 0xf0a020;

/**
 * A message's content as Discord shows it. A card is a Hub line, small and grey, with its bold lead (PC26). Discord has
 * no fold in a message, so folded details go behind a spoiler, hidden until a person taps it (X24).
 */
export function discordContent(text: string, opts: Shape): string {
  const main = opts.card ? subtext(text, opts.lead) : opts.lead ? `**${opts.lead}** ${text}` : text;
  return opts.folded ? `${main}\n||${opts.folded.replaceAll("||", "| |")}||` : main;
}

/** Buttons as Discord's components: action rows of up to 5 buttons, green for yes, red for no, and the ones of a menu as a select of up to 25 options (Discord's component reference). */
function components(all: Button[]): unknown[] {
  const rows: unknown[] = [], buttons = all.filter((b) => !b.menu), options = all.filter((b) => b.menu);
  for (let i = 0; i < buttons.length; i += 5) {
    rows.push({ type: 1, components: buttons.slice(i, i + 5).map((b) => ({ type: 2, style: b.kind === "yes" ? 3 : b.kind === "no" ? 4 : 2, label: b.label, custom_id: (b.box ? BOX : "") + b.id })) });
  }
  if (options.length) rows.push({ type: 1, components: [{ type: 3, custom_id: `menu:${options[0]!.id}`, placeholder: options[0]!.menu, options: options.slice(0, 25).map((b) => ({ label: b.label, value: b.id })) }] });
  return rows;
}

/** What a forward carries: Discord copies the forwarded message into the forward's snapshots (message snapshot object). */
const snapshots = (m: any): any[] => (m.message_snapshots ?? []).map((s: any) => s.message ?? {});

/**
 * Every file a message holds (MS26): its attachments, a forward's attachments, and its stickers and a forward's. An
 * attachment's origin is the message that carries it, so a read of that message hands a new signed address.
 */
function filesOf(m: any, place: string, cdn: string): IncomingFile[] {
  const voice = ((m.flags ?? 0) & IS_VOICE_MESSAGE) !== 0;
  const parts = [m, ...snapshots(m)];
  const attached = parts.flatMap((p) => (p.attachments ?? []).map((a: any): IncomingFile => {
    const type = String(a.content_type ?? "");
    const kind = voice ? "voice" : type.startsWith("image/") ? "photo" : "file";
    return { ref: String(a.url), kind, name: String(a.filename ?? "file"), origin: `${m.channel_id ?? place}/${m.id}/${a.id}`, ...(typeof a.size === "number" ? { size: a.size } : {}) };
  }));
  const stickers = parts.flatMap((p) => (p.sticker_items ?? []).map((st: any): IncomingFile => {
    const type = STICKER_TYPE[Number(st.format_type)] ?? "png";
    return { ref: `${cdn}/stickers/${st.id}.${type}`, kind: type === "json" ? "file" : "photo", name: `${st.name ?? "sticker"}.${type}` };
  }));
  return [...attached, ...stickers];
}

/** A message's words, a forward's included. */
const textOf = (m: any): string => [m, ...snapshots(m)].map((p) => String(p.content ?? "")).filter(Boolean).join("\n\n");

function repliedOf(m: any, place: string, me: string, cdn: string): Replied {
  return { id: String(m.id), account: String(m.author?.id ?? ""), own: m.author?.id === me, text: textOf(m), sentAt: new Date(m.timestamp), files: filesOf(m, place, cdn) };
}

function toIncoming(m: any, place: string, me: string, replied: Replied | null, cdn: string): Incoming {
  return {
    id: String(m.id), place, account: String(m.author?.id ?? ""), name: String(m.author?.global_name || m.author?.username || ""), own: m.author?.id === me,
    text: textOf(m), sentAt: new Date(m.timestamp), replyTo: m.message_reference?.message_id ?? null, replied,
    files: filesOf(m, place, cdn),
    edit: false,
  };
}

/** A reset already known is a deferral, not another rejected delivery attempt (MS21). */
export class RateLimited extends PlatformError {
  constructor(readonly retryAt: Date, readonly attempted: boolean, said = "") { super(429, said || line("causeDiscordRateLimited")); }
  posted(): Extract<Posted, { ok: false }> {
    return { ok: false, cause: this.attempted ? `${this.status} ${this.said}` : "", unsure: false, retryAt: this.retryAt, deferred: !this.attempted };
  }
}

/**
 * A read of Discord that did not come back, in the log as what it is (X29): a rate limit is a wait, at debug where the
 * Hub held the request back for a reset it knew, its normal pacing, and at info where Discord answered 429; anything
 * else is a failed read, with `reason`.
 */
export function logRead(log: Log, e: unknown, now: Date, reason: string): void {
  if (e instanceof RateLimited) log.write(e.attempted ? "info" : "debug", "logReadWaits", { platform: "discord", seconds: Math.max(1, Math.ceil((e.retryAt.getTime() - now.getTime()) / 1000)) });
  else log.write("warning", "logReadFailed", { platform: "discord", reason });
}

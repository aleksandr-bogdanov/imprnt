// The chat app seam (seam 2): Discord and Telegram behind one adapter. The Hub reads new messages, posts a message,
// downloads an attached file and tests the bot's rights through it, and nothing else of the Hub speaks to a platform.
// Each platform's address is one setting, so a test points it at a fake server on the machine itself.

export const PLATFORMS = ["discord", "telegram"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** What an attached file is, as the agent is told: a voice note, a photo, or any other file sent as a file (MS26). */
export type FileKind = "voice" | "photo" | "file";

export interface IncomingFile {
  /** How the platform finds the file again: Discord's address of it, Telegram's file id. */
  ref: string;
  kind: FileKind;
  name: string;
  /** On Discord, the channel, message and attachment it came in ("c/m/a"): a new address is read from there once the one in `ref` expires. */
  origin?: string;
  /** The file's size in bytes, as the platform gives it with the message: a file over its limit for a bot is never fetched (VN17). */
  size?: number;
}

/** The message a reply answers, as the platform hands it with the reply (MS31). */
export interface Replied {
  id: string;
  account: string;
  own: boolean;
  text: string;
  sentAt: Date;
  files: IncomingFile[];
}

export interface Incoming {
  /** The platform's own id of the message, unique within its chat. */
  id: string;
  /** The Discord channel, the Telegram chat or the topic of one it was written in. */
  place: string;
  /** The sender's account on the platform. */
  account: string;
  /** The sender's profile name, as the platform shows it. */
  name: string;
  /** The message is the bot's own post. */
  own: boolean;
  text: string;
  /** When the person sent it, as the platform gives it (MS04). */
  sentAt: Date;
  /** The id of the message it replies to (MS31). */
  replyTo: string | null;
  /** That message itself, when the platform gives it. */
  replied: Replied | null;
  files: IncomingFile[];
  /** A later version of a message the Hub already read: never followed (MS03). */
  edit: boolean;
  /** Telegram's media group: an album comes as one message per photo, all with this id (VN22). */
  album?: string;
}

/** A file a chat sends, from the store: posted as a picture when `photo`, else as an attachment (VN26). */
export interface Upload { name: string; bytes: Uint8Array; photo: boolean }

/** One button under a message: `id` comes back with a press; `kind` colours it on Discord. */
export interface Button { id: string; label: string; kind?: "yes" | "no" | "plain"; /** The words of the menu it is picked from, where the platform has menus. */ menu?: string; /** A press opens a box to write in, and comes with what was written; left out where the platform has none. */ box?: true }

/** How a message the Hub posts or edits looks. */
export interface Shape {
  /** An agent's words, whose quotes and code blocks the platform shows as its own. */
  formatted?: boolean;
  /** A status card: a small grey line on Discord, an italic one on Telegram, with its bold lead (PC26). */
  card?: boolean;
  /** A bold lead before the text: on a card, a stopped turn or an undelivered answer (PC16). */
  lead?: string;
  /** Text shown folded under the message: details a person opens when they want them (X24). */
  folded?: string;
  /** Text shown in a box of its own under the message; an empty one takes the box away on an edit. */
  quoted?: string;
  /** A coloured strip beside all but the first line, for what waits for its person; false takes it away on an edit. */
  strip?: boolean;
  buttons?: Button[];
  /** Posted without a notification, where a person's report setting silences a line's alert (X32). */
  silent?: boolean;
}

/** A person pressed a button under one of the Hub's messages. */
export interface Press {
  /** The platform's id of the press, and Discord's token to answer it with. */
  id: string;
  token?: string;
  application?: string;
  place: string;
  /** The platform's id of the message the button is under. */
  message: string;
  account: string;
  /** The button's id. */
  data: string;
  /** What the person wrote in the box the button opened. */
  said?: string;
  /** Discord's own rows of buttons under the message, as they were when one was pressed. */
  components?: unknown[];
}

/** A person made or renamed a topic of their private chat with the bot, by hand. */
export interface TopicChange { place: string; account: string; name: string }

export interface Read {
  messages: Incoming[];
  /** Presses that came with the read: Telegram's callback queries (AP17). */
  presses?: Press[];
  /** Topics made or renamed by hand that came with the read, on Telegram (CH09 CH52). */
  topics?: TopicChange[];
  /** Where the next read starts: Discord's newest message id in the chat, Telegram's next update id. */
  cursor: string | null;
}

export type Posted =
  | { ok: true; id: string }
  /** `unsure`: the platform may have taken the post (MS21). `gone`: an edit target was deleted (PC02).
   * `retryAt`: the platform's reset time. `deferred`: a known limit prevented a request; it is no failed try.
   * `refused`: the platform refused the post's own form, so the same post can never land. `placeGone`: the topic it goes
   * to is not there any more (CH37). */
  | { ok: false; cause: string; unsure: boolean; gone?: boolean; retryAt?: Date; deferred?: boolean; refused?: boolean; placeGone?: boolean };

/**
 * How a delete or a reaction went: done; failed for now, so it may be tried again; or refused for good. The Hub takes
 * a client error other than too many requests (4xx but 429) as refused for good, since the same request gets the same
 * answer; Telegram's own error codes are "subject to change" (Bot API: making requests), and it deletes no message
 * sent 48 hours ago or more (Bot API: deleteMessage).
 */
// A rate-limited cleanup carries the same retry/accounting information as a post.
export type Done = "done" | "failed" | "refused" | Extract<Posted, { ok: false }>;

/** A platform's answer that will be the same however often the request is made again. */
export const forGood = (e: unknown): boolean => e instanceof PlatformError && e.status >= 400 && e.status < 500 && e.status !== 429;

/** One right the bot needs, in the platform's own words for it (IH15). */
export type Right = "content" | "view" | "send" | "documents" | "history" | "files" | "reactions" | "channels" | "roles" | "audit" | "threadsPublic" | "threadsPrivate" | "threadsSend" | "readAll";

/** `server` marks rights missing on a Discord server as a whole, which stop every chat there; elsewhere they touch only that place. `name` is a category's own. */
export interface Missing { place: string; rights: Right[]; unknown?: true; archive?: true; server?: true; name?: string }

/**
 * What one message may hold: on Discord 2000 characters of content and 80 per button label (Discord's message
 * resource, Create Message; component reference, Button), on Telegram 4096 characters of text after entities parsing
 * (Bot API: sendMessage), whose button text has no stated limit. `box` is what a box under a message holds besides: 4096
 * characters in a Discord embed (message resource: embed limits), while Telegram counts a quote with its message.
 */
/**
 * The largest file a bot may send, and the largest it may send as a picture, in bytes: on Discord "the default limit
 * is 20 MiB for all users", per file, higher only with Nitro or a server's boosts (Discord's reference: uploading
 * files); on Telegram 50 MB a file (Bot API: sendDocument) and 10 MB a photo (sendPhoto). A file over its limit goes in
 * parts (VN28).
 */
export const UPLOADS: Record<Platform, { send: number; photo: number }> = {
  discord: { send: 20 * 1024 * 1024, photo: 20 * 1024 * 1024 },
  telegram: { send: 50 * 1024 * 1024, photo: 10 * 1024 * 1024 },
};

/**
 * A Hub line as each platform shows one, the one formatter for it wherever it is written, a chat's app at hand or not:
 * on Discord subtext markdown, which holds one line, so every line of it is small and grey, with its bold lead; on
 * Telegram its lead before it (MS23).
 */
export const HUB_LINES: Record<Platform, (text: string, lead?: string) => string> = {
  discord: (text, lead) => (lead ? `**${lead}** ${text}` : text).split("\n").map((l) => l.startsWith("-# ") ? l : `-# ${l}`).join("\n"),
  telegram: (text, lead) => (lead ? `${lead} ${text}` : text),
};

export const LIMITS: Record<Platform, { text: number; label: number; box?: number }> = { discord: { text: 2000, label: 80, box: 4096 }, telegram: { text: 4096, label: Infinity } };

export interface ChatApp {
  platform: Platform;
  /** The most characters one post holds: 2000 on Discord, the limit for every bot, and 4096 on Telegram (MS18). */
  limit: number;
  /**
   * New messages since `cursor`: of one Discord channel, oldest first; or on Telegram of every chat at once, waiting on
   * the platform up to `waitSeconds` for the next one (MS29).
   */
  read(place: string | null, cursor: string | null, opts?: { waitSeconds?: number; signal?: AbortSignal }): Promise<Read>;
  /** Posts a text, shaped as `opts` says. */
  post(place: string, text: string, opts?: Shape): Promise<Posted>;
  /** Edits one of the Hub's messages in place: its text and its buttons, none removing them (PC02 AP15). */
  edit(place: string, id: string, text: string, opts?: Shape): Promise<Posted>;
  /** Keeps one of the Hub's messages at hand at the top of its chat, without a sound (ML58). What the platform refuses is left as it is. */
  pin?(place: string, id: string): Promise<void>;
  /** Deletes one of the Hub's messages (PC12). */
  remove(place: string, id: string): Promise<Done>;
  /** Takes the bot's own reaction off a message. */
  unreact(place: string, id: string, emoji: string): Promise<Done>;
  /** Answers a press: quietly, or with a note only the person who pressed sees (AP04). */
  answerPress(press: Press, note?: string): Promise<void>;
  /** Answers a press by showing it taken: its button says so and no other can be pressed, with nothing read first. */
  takePress?(press: Press): Promise<void>;
  /** The buttons as they were before a press that could not be carried out. */
  givePressBack?(press: Press): Promise<void>;
  /** Posts a file, with one line beside it. */
  postFile(place: string, name: string, text: string, line: string): Promise<Posted>;
  /** Posts a file a chat sends, with an optional line beside it (VN26). */
  postUpload(place: string, file: Upload, caption: string): Promise<Posted>;
  /** The largest file a bot may fetch, in bytes; null when the platform sets no limit (VN17). */
  fetchLimit: number | null;
  /** Shows that the Hub took the message and works on it. */
  typing(place: string): Promise<void>;
  /** A file's bytes; `again` on a retry, when an address the platform signed may have expired. */
  download(file: IncomingFile, opts?: { signal?: AbortSignal; again?: boolean }): Promise<Uint8Array>;
  /** Every right the bot lacks, by the place it lacks it in: the chats' places, and Discord's folders the Hub manages (IH15). */
  missingRights(places: string[], folders?: string[]): Promise<Missing[]>;
  /** The bot's own account, or null when the token is refused. */
  me(): Promise<{ id: string } | null>;
  /** An account's profile name, or null when the platform does not give it. */
  profileName(account: string): Promise<string | null>;
  /** A Hub line as this platform shows one: small and grey on Discord, with a bold lead; plain on Telegram (MS23). */
  hubLine(text: string, lead?: string): string;
}

/** Thrown by an adapter when the platform cannot be reached or refuses: its own words, for the warning or the log. */
export class PlatformError extends Error {
  /** `code` is the platform's own error code where it gives one, as Discord's JSON error codes; `detail` its field errors. */
  constructor(readonly status: number, readonly said: string, readonly code: number | null = null, readonly detail = "") {
    super(said);
    this.name = "PlatformError";
  }
}

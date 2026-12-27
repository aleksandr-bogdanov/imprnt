import type { SQL } from "bun";
import type { ChatApp, Platform } from "../chat/app.ts";
import type { ChatRow } from "../chat/posts.ts";
import type { Clock } from "../clock.ts";
import type { TurnDeps } from "../engines/driver.ts";
import type { Home } from "../home.ts";
import type { Log } from "../log.ts";
import type { HubTool, McpContext } from "../mcp/server.ts";
import type { Page } from "../board/html.ts";
import type { Form, Item } from "../board/api/types.ts";
import type { SettingsList, SettingsTable } from "../board/api/types-accounts.ts";
import type { LineKey } from "../text/catalog.ts";
import type { Entry } from "../text/entry.ts";

// What a plugin is (page 222): one folder whose index.ts exports one of these. Every part but the name is its own to
// leave out, and the Hub knows a plugin by nothing else.

/** What the Hub hands a plugin's own code, on the main machine. */
export interface PluginDeps {
  /** The plugin's own name: its folder's. */
  id: string;
  sql: SQL; home: Home; clock: Clock; machine: string; log: Log;
}
/** The same while the chats run, with what it takes to post and to run a model. */
export interface RunDeps extends PluginDeps {
  apps: Partial<Record<Platform, ChatApp>>; turn: TurnDeps; signal: AbortSignal;
}

/** Work at a time (PG08): every so many minutes, or once a day at a time in the household's zone. */
export type Job = { name: string; run(d: RunDeps): Promise<void> } & ({ every: number } | { at: string });

/** One field of the simple settings: kept for each person by the Hub, read with `settingsOf`. */
export type Field = { name: string; label: string; help?: string } & (
  { kind: "text" | "textarea" | "number" | "switch" | "time" } | { kind: "secret" } | { kind: "choice"; choices: { value: string; label: string }[] });
/** One button of the simple settings: what it says once it is done; one that throws says why. */
export interface PluginButton { name: string; label: string; confirm?: string; press(d: PluginDeps, person: number): Promise<string> }

/** A person's settings as the Board and the app draw them, without knowing the plugin. */
export interface SettingsView {
  about?: string;
  /** Said while there is no item. */
  empty?: string;
  /** Things with a state of their own, each with its presses and the forms behind them. */
  items?: (Item & { forms?: Form[] })[];
  /** Forms shown open, saved with their button. */
  forms?: Form[];
  /** Lists whose rows a person adds, takes off, and gives a value from a menu or a text. */
  tables?: SettingsTable[];
  /** Forms behind a button, for something new. */
  add?: Form[];
}
export type { SettingsList, SettingsTable };
/** What a press did. `typed` is what the form held when it was refused, never a secret, and `at` the list it was about, which is shown next. */
export interface Pressed { notice: string; refused?: boolean; typed?: Record<string, string>; at?: string }

export type SettingsPart =
  | { fields: Field[]; buttons?: PluginButton[] }
  | {
    view(d: PluginDeps, page: Page, person: number, pressed?: Pressed): Promise<SettingsView>;
    /** Carries out the press `name`, the last part of /plugins/<id>/<name>; null when there is no such thing. `all` gives every value of a field that may have several. */
    press(d: PluginDeps, name: string, person: number, text: (field: string) => string, all: (field: string) => string[]): Promise<Pressed | null>;
  };

/** What a person's message replies to, when that is a post or a question of the Hub's. */
export interface RepliedTo { question: number | null; post: number | null }
/** What a plugin adds to a person's message on its way to the agent (PG10). */
export interface Brought {
  lines: string[];
  /** Runs as the engine takes the message, never for a turn that ended before. */
  taken?(sql: SQL): Promise<void>;
  /** The lines hold what the message replies to, so the Hub need not say it again. */
  answers?: boolean;
}

export type PluginTool = HubTool & { call(ctx: McpContext | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>> };

/** Beside its index.ts a plugin may have a folder `skills`, each skill a folder with a SKILL.md, which every chat's agent is told of while it is on. */
export interface HubPlugin {
  name: string;
  about: string;
  /** Its words, when they live in the text catalog; each key is the plugin's alone. */
  lines?: Record<string, Entry>;
  /** For each line a warning is raised with: its title and its state in a few words. A warning's kind starts with the plugin's name and a hyphen. */
  warnings?: Record<string, readonly [string, string]>;
  /** Its tables, made at every start, so each statement can run again (PG07). */
  store?: {
    schema: string[];
    /** Which backup part takes each table: with the notes, or with the chats when it points at them. `never`: what no backup may hold. */
    tables?: string[]; chatTables?: string[]; never?: string[];
  };
  /** Runs once a second while the plugin is on. `once` starts work unless the same is still running. */
  start?(d: RunDeps): { tick(once: (key: string, work: () => Promise<unknown>) => void): Promise<void> };
  jobs?: Job[];
  /** The programs of the machine it needs, such as ffmpeg: one that is missing is named on the Plugins page. */
  needs?: string[];
  /** The tools a chat's agent gets, made when they are asked for, once the plugin's lines are known. */
  tools?(): PluginTool[];
  /** How a tool's use is shown as a step: "<tool>" or "<tool>:<action>", with the argument that names what it is about. */
  steps?: Record<string, readonly [LineKey, string?]>;
  /** Lines a person may mark important, by their key and the words that name them. */
  lineTypes?: (readonly [LineKey, LineKey])[];
  /** Lines that may go to a person's General, because they cannot wait. */
  general?: LineKey[];
  /** What it adds to a person's message in a chat. `most` is the most characters. */
  bring?(d: { sql: SQL; clock: Clock; zone: string; most: number }, chat: ChatRow, message: { id: number; person: number | null }, replied: RepliedTo | null, signal: AbortSignal): Promise<Brought>;
  settings?: SettingsPart;
  /** Its lines on Status, drawn at every look. */
  status?(sql: SQL, page: Page): Promise<Item[]>;
  /** What each of its secrets is, by its name under plugins/<id>/. */
  secrets?(sql: SQL): Promise<Map<string, string>>;
}

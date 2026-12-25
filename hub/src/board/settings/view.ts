import type { ListedModel } from "../../engines/openrouter.ts";
import type { Agents, Engine } from "../../engines/presets.ts";
import type { SettingKey, Settings } from "../../settings/settings.ts";
import type { Line, LineKey } from "../../text/catalog.ts";

// What every Settings tab is drawn from: the household's settings and agents, the store's people and machines, and what
// the press the page answers did. The server reads it once; each tab draws only its own part.

export interface PersonRow { server_name?: string | null; id: number; name: string; quiet: string | null; important: string[]; zone_join?: string | null; ack_limit: number; start_limit: number; step_limit: number; delivery_limit: number; transcribe_limit: number;
  /** The person's chat app, for the line under their name. */ app?: string | null;
  /** Their open chats, by the setup each runs on and whether it follows their default, for the line that says which chats a change reaches (EN37). */ chats?: { preset: string | null; follows?: boolean }[] }

/** A person's late limits, by the form field and the store's column (MS13 MS07). */
export const LIMITS: [string, LineKey][] = [["ack_limit", "personLimitAck"], ["start_limit", "personLimitStart"], ["step_limit", "personLimitStep"], ["delivery_limit", "personLimitDelivery"], ["transcribe_limit", "personLimitTranscribe"]];

export interface PresetDraft { action: string; fields: Record<string, string> }

/**
 * Settings' parts, in the rail's order; each has its own address under /settings. Household settings is one page of two
 * parts, `chats` and `household`, which a program reads and saves apart (BD69).
 */
export const TABS = ["agents", "people", "plugins", "chats", "machines", "keys", "household"] as const;
export type Tab = (typeof TABS)[number];

/** Parts the server reads apart from the settings, because each needs the store or the secret store. */
export interface Panes {
  /** A line the People list opens with, such as a tool sign-in's outcome for a person no longer known (LG30). */ note?: string;
  /** Keys and logins: the secrets' rows, drawn by the secret store's own page code (SE12). */ keys?: string;
  /** How many secrets are not set, for the rail (SE12). */ keysUnset?: number;
  /** Which of the household's keys hold a value, by the key's name, for a setup's readiness and the add form's key list. */ keysSet?: Record<string, Date | null>;
  /** A person's tools with their sign-in state (LG38 LG41). */ tools?: string;
  /** A person's instructions and their switches (PL06). */ instructions?: string;
  /** The plugins with their switches and settings (PG03 PG06). */ plugins?: string;
  /** The rules for shared notes, on their own sub-page (SZ07). */ rules?: string;
  /** The machines' cards, join requests and update note (BD50 BD51). */ machines?: string;
  /** Whether a machine waits to join, an update waits, or a machine is not seen: the Machines tab's needs-you marker. */ machinesNeed?: boolean;
  /** Each joined machine's most working chats, by its ID, for the Machines tab's status line (SL10). */ slots?: Record<string, number>;
  /** How many joined machines miss each engine or fail its check, for the Agents tab's status (IH16). */ engineProblems?: Partial<Record<string, number>>;
}

export interface SettingsView {
  settings: Settings;
  agents: Agents;
  /** The household's people from the store; undefined when it cannot be read now (X19). */
  people?: PersonRow[];
  version: string;
  copy: boolean;
  /** The tab drawn, and the page under it: a person's id, new, an add flow's combination, shared-notes. */
  tab?: Tab;
  sub?: string;
  /** /settings itself: the index of tabs on a phone, the rail and Agents on a wide screen. */
  index?: boolean;
  /** What the person typed, kept in the fields after a refused save (BD46). */
  typed?: Partial<Record<SettingKey, string>>;
  presetDraft?: PresetDraft;
  engineOffers?: Partial<Record<Engine, string>>;
  /** The efforts each engine, on the versions the household's machines run, listed for its models: the only choices Add a setup offers, by engine (EN25). */
  efforts?: { engine: string; model: string; effort: string }[];
  /** The models each engine has run here, which its preset's Model offers (EN26). */
  ranModels?: { engine: string; model: string }[];
  /** The models OpenRouter lists, for a preset that pays it (EN26). */
  listedModels?: ListedModel[];
  /** What each recognizer needs, there or not, for what its row says (VN23). */
  voice?: { key: boolean; parakeet: boolean };
  /** The address of the Hub's own Grafana, which Dashboards opens while no other is set. */
  charts?: string;
  /** The line a save answered with. */
  notice?: Line;
  /** After Show current values: the current values, with what was typed next to them (BD56). */
  current?: boolean;
  /** The save was refused because the page was older than the file (BD46). */
  stale?: boolean;
  panes?: Panes;
  /** The household's joined machines, by the ID a person's default names and the name a person reads; undefined when the store cannot be read. */
  machines?: { machine: string; name: string }[];
  /** The press the page answers: its route, the person or machine it named, the group whose Save it was, and what Add a person was given. */
  press?: { action: string; person?: string; machine?: string; group?: string; accounts?: string; name?: string; vault?: string; app?: string; account?: string; server?: string };
  /** The settings a save changed, which its line names. */
  changed?: SettingKey[];
  /** The preset a press was about, under its new ID when a save gave it one (EN04). */
  landed?: string;
}

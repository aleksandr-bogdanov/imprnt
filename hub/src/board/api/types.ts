// The Board's API contract, version 1 (BD61 to BD70): the shapes a program such as the Mac app reads and presses with.
// Every string a person reads is a catalog line or a value; every repeated thing has a stable id; `ISO` is an ISO-8601
// UTC string. Beside the worded lines sit the values behind them, numbers, exact times and kinds, which a program
// sorts, groups and formats itself (BD69). A program decodes an unknown `type` of view, input or control as unsupported and opens the same Board
// path in the browser instead.

import type { KeysView, PeopleView, PersonAddView, PersonView, PluginsView, ProviderView } from "./types-accounts.ts";
import type { Measure } from "../settings/amounts.ts";
import type { BackupView, LogsView } from "./types-backup.ts";

export type ISO = string;

export type Answer =
  | { type: "page"; page: View }
  | { type: "go"; go: string }
  | { type: "said"; notice: Notice }
  | { type: "error"; code: "missing" | "unavailable" | "too-large"; said: string };

export interface Notice {
  /** stale: a save over a newer change (BD46); invalid: a value or change refused. */
  code: "done" | "said" | "stale" | "invalid";
  said: string;
  /** The Board's toast for it stays until the page is left. */
  stays: boolean;
  /** The input name the refusal is about, when the handler names one. */
  field?: string;
}

export type State = "ok" | "bad" | "on" | "idle";
export interface When { at: ISO; line: string }
export interface Action {
  id: string;
  type: "press";
  label: string; path: string; fields: Record<string, string[]>;
  style: "primary" | "default" | "quiet" | "danger";
  /** Ask yes first, in these words: a program's own line, not on the page (BD62). */
  confirm?: string;
  /** Seconds, when not the default. */
  timeout?: number;
  /** The Board shows it and it cannot be pressed now, as Check again while a check runs. */
  disabled?: boolean;
}
/** browser: open the Board path in the default browser. */
export interface Link { id: string; type: "link"; label: string; path: string; browser: boolean }
export type Control = Action | Link;
export interface Input {
  id: string; name: string; label: string;
  /**
   * `checks`: any number of its choices, each one value; `secret`: typed and never shown, such as a key; `time`: a time
   * of day as HH:MM, in the household's zone; `modes`: one of its `modes`, stored as its value, and its number after a
   * space where it takes one.
   */
  kind: "text" | "choice" | "segmented" | "number" | "switch" | "textarea" | "checks" | "secret" | "time" | "modes";
  /** Current; a switch is ["on"] or []. */
  value: string[];
  /**
   * `confirm`: a pick of it asks yes first, as a preset of another engine does. `group`: what a long list is sorted
   * under, as a model's maker, with the group's choices together. `line`: what comes with it, shown beside it once it is ticked.
   */
  choices?: { value: string; label: string; confirm?: string; group?: string; line?: string }[];
  /** Offered; any value may be typed. */
  suggestions?: { value: string; label?: string }[];
  /** What a number measures, which a program words by its system. A number with \`suggestions\` is an amount, offered as a menu. */
  measure?: Measure;
  modes?: { value: string; label: string; amount?: { label: string; unit: string; unitOne?: string; measure?: Measure; min: number; max?: number; start: number; suggestions: { value: string }[] } }[];
  /**
   * A name made from the form's other inputs while this one is empty: `{model}` is the label of the picked `model`, or
   * the typed `model-other`, and `{provider}` that of the picked `provider`. `recommended` is the model whose label also says so, with its bare name.
   */
  naming?: { form: string; recommended?: { value: string; label: string } };
  /** The input does something only while another of its form holds one of these values, and shows only then. */
  when?: { input: string; values: string[] };
  /** What keeps the pick from working now, and the form that puts it right, where there is one. */
  note?: { line: string; set?: Form };
  /** The word beside the number, and the one beside 1. */
  unit?: string; unitOne?: string; min?: number; max?: number; placeholder?: string; help?: string;
  /** The value a person can go back to, as it is stored. */
  default?: string;
  /** The page of another site where its value is made, opened in the browser. */
  link?: { label: string; url: string };
  /** Its help belongs under its name, which alone is misread. */
  explained?: true;
  /** After Show current values: what was typed, shown beside (BD56). */
  typed?: string;
  changed?: boolean;
  /** The short tooltip a program shows for it: a program's own line, not on the page (BD62). */
  tip?: string;
  /** What the empty or default choice follows now: the household's value, which a program names beside "Default". */
  resolved?: string;
}
export interface Form {
  id: string; title: string; about?: string; lines?: string[]; inputs: Input[]; submit: Action;
  /** The settings version the form was read with; kept with a draft until submit (MA12 BD68). */
  version?: string;
  /** Sent at once when a choice is picked, with no Save button: each choice of its one segmented input is a press. */
  pick?: boolean;
  /** A program sends it as each input changes, the whole form each time, with no Save button. */
  apply?: boolean;
}
export interface Fact {
  id: string; label: string; value: string; state?: State; meter?: number; pill?: string; hint?: string; link?: Link;
  /** The values behind the line: a share's used and total (GB), a count, load or degrees, a moment, an amount in US dollars. */
  used?: number; total?: number; number?: number; at?: ISO; amount?: number | null;
  /** The amount is what a plan's use would cost at API prices. */
  plan?: boolean;
  /** Nothing records it: its value says "not recorded". */
  missing?: boolean;
}
export interface Item {
  id: string; title: string; subtitle?: string; state?: State; stateLine?: string;
  lines?: string[]; facts?: Fact[]; folded?: string[]; controls: Control[];
  /** The thing by its own name, and its state in a few words, as a program lists it: a cut-off turn's chat and "reply stopped halfway". */
  name?: string; value?: string;
}
export interface ViewBase {
  type: string; path: string; title: string; zoneLine: string;
  /** Seconds: page.refresh as the Board sets it. */
  refresh?: number;
  notice?: Notice;
  /** false when the store could not be read. */
  complete: boolean;
}

export interface Meta {
  api: 1; hub: string; machine: string; zone: string; zoneLine: string;
  /** The Board's menu; native: the API has it. */
  nav: { id: string; path: string; label: string; native: boolean }[];
  /** The Settings tabs, in rail order. */
  settings: { id: string; path: string; label: string; native: boolean }[];
}

export interface Summary {
  /** false: the store did not answer; a program then forgets nothing (MA17). */
  complete: boolean;
  checked: When | null; checkedLine: string; running: boolean; failed?: string;
  /** As Status, the slots-above filter applied. */
  warnings: Warning[];
  /** ids: "join:<request>", "grafana:<uid>:<version>", "update:<version>". */
  asks: Item[];
  /** id: "cutoff:<chat id>", one per chat, as Status lists them. */
  cutOff: Item[];
  /** Warnings with group < 2, plus asks, plus cutOff. */
  waiting: number;
  zoneLine: string;
}

export interface Warning {
  id: string; key: string; machine: string; kind: string; raisedAt: ISO; checkedAt: ISO;
  what: string; todo: string; asOf: string; facts: string[];
  /** The thing and where it is, its state in a few words, and the step a person takes that no control does (BD21). */
  title: string; value?: string; step?: string;
  /** 0 offers a press, 1 a step for a person, 2 informs (folded). */
  group: 0 | 1 | 2;
  /** The Board's order: Use, Retry, Log in, Finish, Fix with an agent, Install Docker, Open, Seen. */
  controls: Control[];
}

export interface StatusView extends ViewBase {
  type: "status";
  checked: When | null; checkedLine: string; running: boolean; failed?: string; pressedLine?: string;
  /** Check again, Sync now. */
  controls: Control[];
  /** Every field below absent: the program keeps what it shows. */
  topOnly?: boolean;
  warnings?: { unread?: string; empty?: string; act: Warning[]; info: Warning[]; infoTitle?: string };
  /** The questions waiting for a yes, as the summary has them: ids "join:<request>", "grafana:<uid>:<version>", "update:<version>". */
  asks?: Item[];
  /** One item per chat with a cut-off turn waiting: id "cutoff:<chat id>". */
  cutOff?: { unread?: string; empty?: string; items: Item[] };
  /** Each provider by its name, with a link to /providers/<id> in the browser, and its use as values; state bad when a login of it is broken or its key out of credit. */
  providers?: { unread?: string; empty?: string; items: (Item & { usage?: ProviderUsage })[] };
  /**
   * Facts: runner, memory (meter, pill, used, total), chats (number), load (hint, number), disk (meter, pill, used,
   * total), temperature (pill, number), last report (at). `touch`: online, offline (out of touch), or late (its report
   * is older than Status's limit).
   */
  machines?: { unread?: string; empty?: string; items: (Item & { touch?: "online" | "offline" | "late" })[] };
  /** What each plugin switched on has to say, under its name; absent when none has (PG04). */
  plugins?: { id: string; name: string; items: Item[] }[];
  /** Items: id "cost:<chat id>". `spent` and `atApi` are the period's totals in US dollars; each chat's own is on its Chats row. */
  costs?: { title: string; total?: string; about?: string; unread?: string; empty?: string; priced: Item[]; none?: { title: string; items: Item[] };
    period?: string; spent?: number; atApi?: number };
  /**
   * A line about a warning carries `event`, the catalog's word for it in `kind`, and the warning by its `title` and
   * `value`, as its card names it (BD25); any other line is its whole line as `title`. `older`: the cursor of the page
   * before, read at `/?history=<older>`.
   */
  history?: { unread?: string; empty?: string; rows: HistoryRow[]; older?: string };
  /** The gap count line, and its number: null when it could not be read. */
  foot?: string; gaps?: number | null;
}

export interface HistoryRow { id: string; at: ISO; time: string; event?: "raised" | "seen" | "cleared"; kind?: string; title: string; value?: string; times?: string }

/**
 * A provider's use: a plan's windows (percent used, when each resets, whose login when not the household's), or a key's
 * spend over the Spend period. A person's own login carries the person's id and name. Each login has its five-hour window: `used` null when it has not been read, and `absent`
 * when the plan has no such window.
 */
export interface ProviderUsage {
  kind: "plan" | "key";
  windows?: { window: "fiveHours" | "week"; used: number | null; absent?: true; resetsAt: ISO | null; personId?: number; person?: string }[];
  spent?: number | null;
}

/** A chat's state beyond its normal one (BD70), worst first. */
export type ChatStatusKind = "cutOff" | "outOfTouch" | "gone" | "held" | "answering" | "switching" | "reopening" | "reconnecting" | "paused" | "making" | "archiving" | "deleting";

export interface ChatRow {
  id: string; chat: number; name: string; person: string; platform: string; server?: string;
  state: { line: string; state: State }; runsOn: string; runsOnMore: string[]; switching?: string;
  last: When | null; lastLine: string;
  /** Stop while a turn runs (BD59); Reopen on archived rows; Reconnect on a chat whose channel only the Board can bring back (CH53). */
  controls: Control[];
  /** people[].id; `channel` the chat app it lives in, `platform` its words ("Discord, Home"). */
  personId: number; channel: "discord" | "telegram"; archived: boolean;
  /** Absent in its normal state, open and quiet or archived. `lines`: each message held for it, as the Board words it;
   * `since`: when an answer or a switch began. */
  status?: { kind: ChatStatusKind; line: string; state: State; lines?: string[]; since?: ISO };
  /** Its cost over the Spend period, in US dollars: null when no price is recorded; `plan`: at API prices (BD58). */
  cost: { amount: number | null; plan: boolean };
  /** What it runs on as values: the engine's name, the model it really ran on else its setup's, the preset's name, its
   * own effort only where it differs from the preset's, and its machine's name. Empty where it has no setup. */
  engine: string; model: string; preset: string; effort?: string; machine: string;
}
export interface ChatsView extends ViewBase {
  type: "chats"; empty?: string; unread?: string;
  columns: { chat: string; person: string; state: string; runsOn: string; last: string };
  /** Messages held for a plan (AM17). */
  held: Item[];
  /** Reconnect (CH53): id "gone:<chat id>". */
  gone: Item[];
  groups: { id: string; title: string; rows: ChatRow[] }[];
  archived?: { title: string; rows: ChatRow[] };
  /** Every chat once, open and archived, for a program that groups and sorts them itself; the household's people in order. */
  rows: ChatRow[];
  people: { id: number; name: string }[];
}

export interface Message {
  id: string; message: number; at: ISO; day: string; time: string; who: string;
  hub: boolean; cut: boolean; cutMark?: string;
  /** Markdown-lite, resolved as the page resolves it: names for mentions, worded stamps; bold, code, strike and blocks kept. */
  text: string;
  /** What the person sent with it, and under the answer what the chat sent back (BD73). */
  files?: AttachmentView[];
  answer?: { who: string; text: string; files?: AttachmentView[] };
}
/**
 * A message's attachment (BD73): its kind as a fixed name, its size in bytes, and the route that serves its bytes. A
 * picture is drawn; anything else is a row with its file name and its `line`, its kind and size worded.
 */
export interface AttachmentView {
  id: string; fileName: string; kind: "image" | "voice" | "file"; size: number; path: string;
  line?: string;
}
export interface ChatView extends ViewBase {
  type: "chat"; chat: number; name: string; crumb: Link;
  /** Its state in the words the Chats list uses, its normal one included (BD70); `kind` beyond the normal one. */
  state: { line: string; state: State; kind?: ChatStatusKind };
  /** Stop (while running), Resume or Reopen, Restart (and its line). */
  head: Control[]; headAbout?: string;
  /** Channel gone and Reconnect, cut-off turns, out of touch, the archived note, moves with Cancel. */
  needs: Item[];
  agent?: { form: Form; now: string; presses: Control[]; about?: string };
  /** Its name with Rename, only where a rename can apply: a Discord chat, open or archived, no General, its channel there (BD72). */
  rename?: Form;
  progress: Form;
  setup: { title: string; facts: Fact[]; permissions?: { label: string; list: string[] }; servers?: { label: string; list: string[] } };
  change: Form;
  /** When it is harvested, the current choice pressed and what it does, and its own longer time limit (HV05 HV15). */
  harvest: { form: Form; now: string; limit: Form };
  /** The person's tools, on their page in Settings, which the API has. */
  tools?: Link;
  downloads?: Item[];
  history: { title: string; empty?: string; messages: Message[]; older?: string; newest: boolean; moved?: { line: string; link: Link } };
  /** Each item also as values: its message, when it came, how many seconds it took, each of its times, and each line said meanwhile at its time. */
  slowest: { title: string; empty?: string; items: { id: string; took: string; text: string; times: string; said: string[]; nothing?: string;
    message: number; at: ISO; tookSeconds: number; stamps: SlowStamps; meanwhile: { at: ISO; text: string }[] }[] };
  /** Its presses in one list: Stop, Resume, Reopen or Reconnect first (style default), then Pause, Compact and Restart (style quiet). */
  toolbar: Control[];
  /**
   * The facts that are no choice of Settings: its agent's state while it has one (its hint when it was read), machine, platform, engine, provider,
   * the last answer's model where it differs, cost over the Spend period and over its whole life (amount, plan; a link to Grafana's spending
   * narrowed to the chat while Grafana answers). `serverTools`: the tool servers that are its person's tools with a sign-in or a key, each linking
   * to that tool's login, with the Board's words for its state when it does not work now ("Signed out", "No key set").
   */
  overview: { facts: Fact[]; permissions: { tool: string | null; rule: string }[]; servers: string[]; serverTools: { server: string; link: Link; mark?: string }[]; personId: number };
  /** The setup change asked and not yet applied, as the change form says it. */
  pending?: string;
}
export interface SlowStamps { came: ISO; pickedUp: ISO | null; started: ISO | null; answered: ISO; sent: ISO | null }

/** A worker's or a council's state as a fixed name; `stateLine` words it as the page does. */
export type WorkState = "waiting" | "working" | "done" | "failed" | "stopped";

/**
 * One thing an agent does or did, on Workers: a worker, a council, or a worker's or council's job with no worker of its
 * own. `worker`: its own page, `/workers/<worker>`. Times are when it started (null while it waits) and ended; `cost`
 * in US dollars, null when none is recorded; `tokens` in and out. A council's state is its stage's (BD53 CO36).
 */
export interface WorkRow {
  id: string; kind: "worker" | "council"; worker?: number;
  task: string; chatId: number; chat: string; setup?: string; machine?: string;
  state: WorkState; stateLine?: string;
  startedAt: ISO | null; endedAt?: ISO | null;
  cost?: number | null; tokens?: { input: number; output: number };
  /** Stop while it runs; Finish for a council stuck closing. */
  controls: Control[];
}
/** Workers (WK15 WK16): what runs now, and what ran, newest first. */
export interface WorkersView extends ViewBase {
  type: "workers"; empty?: string; unread?: string;
  running: WorkRow[]; finished: WorkRow[];
}
/**
 * A worker's own page (WK17): its facts as the page lists them, its commands with their input, its result or why it has
 * none, and what its engine reported, each redacted as the page redacts it (X27).
 */
export interface WorkerView extends ViewBase {
  type: "worker"; row: WorkRow; facts: Fact[];
  commands: { name: string; input?: string }[];
  result?: string; why?: string; reported: string[];
}

/**
 * A machine on Settings' Machines tab (IH14 IH21 IH29 IH30 IH32 IH33 SL10 SL28): `rename` and `slots` are forms; `held`:
 * the answers it held for memory this week; `recommended`: the number of working chats that fits, with `use` setting it;
 * `anyway`: a save held back above that number, to be saved anyway; `retire`: an added machine's Retire and Retire as
 * lost, with the preview of what is lost once asked.
 */
export interface MachineRow {
  id: string; machine: string; name: string; role: "main" | "added"; roleLine: string;
  version: string | null; lastSeen: ISO; older?: string;
  update?: { state: "asked" | "running" | "done" | "failed"; line: string; controls: Control[] };
  rename: Form;
  slots?: { form: Form; max: number; recommended?: number; recommendedLines?: string[]; use?: Action; below?: string; held: number; heldLine: string; anyway?: { line: string; control: Action } };
  retire?: { about: string; controls: Control[]; preview?: { line: string; control: Action } };
}
/** Settings' Machines tab: Update every machine while a version waits, each machine, and the join requests (BD50). */
export interface MachinesView extends ViewBase {
  type: "machines"; unread?: string;
  update?: { version: string; line: string; control: Action };
  machines: MachineRow[];
  joinsTitle: string; joinsEmpty?: string;
  joins: { id: string; machine: string; title: string; askedAt: ISO | null; form: Form; remove: Action }[];
}

/**
 * A setting on Settings' Chats or Household tab: its key, and its value and default as the settings file holds
 * them (BD69). The household's default preset, which saves with the presets, has neither. `advanced`: tuning, which a
 * program shows only when asked to; `fine`: a timer or limit the Hub settles well by itself, shown only when asked for
 * those.
 */
export interface SettingInput extends Input { key?: string; advanced?: true; fine?: true }
/**
 * Settings' Chats or Household tab (BD43 BD68 BD69): each group of the page as a form a program applies as it
 * changes, saved with its tab, its group and the settings version it was read with. `readOnly`: a copy on an added
 * machine, shown and never saved (BD47). Household also shows the settings set at the install and the shared notes' rules.
 */
export interface SettingsTabView extends ViewBase {
  type: "settings"; tab: "chats" | "household"; version: string;
  readOnly: boolean; readOnlyLine?: string;
  groups: (Omit<Form, "inputs"> & { inputs: SettingInput[] })[];
  install?: { title: string; about: string; facts: Fact[] };
  sharedNotes?: { title: string; line: string; link?: Link };
}

/** One of a preset's engine's machines where the engine cannot run, with Install, then its yes once asked (IH16). */
export interface EngineOffer { id: string; machine: string; name: string; line: string; state: "unknown" | "asked" | "running" | "missing"; ask?: string; controls: Action[] }

/**
 * A preset on Settings' Agents tab (EN03 EN04 EN07 EN08 EN23 EN25 EN26 EN27 IH16). `form` is its card, saved as one with
 * Save, its first inputs model, effort and name and the rest under More; `efforts` the choices of effort for each model it
 * offers. `household`: the household's default, with Switch all chats to this, or Make household default and the two
 * ways it asks; `remove`: Remove and what it says first, or why the household default has none.
 */
export interface PresetRow {
  id: string; name: string; engine: string; engineLine: string; pays: "plan" | "key"; paysLine: string; provider: string; model: string; effort: string;
  /** Its own compaction as typed; none follows the household's (CH49). Who asked a chat for it, by the person's id, and when it was made (EN34). */
  compaction?: string; madeBy?: number; madeAt?: ISO;
  form: Form; more: string[];
  /** By model; `price`: what it costs, in one line, for a preset paid by key where it is known. */
  efforts: { model: string; choices: { value: string; label: string }[]; price?: string }[];
  /** Dollars per million tokens, for a preset paid by key whose model has a known price. */
  price?: { input: number; output: number };
  usedBy: { people: { id: number; name: string; role: "default" | "fallback" }[]; chats: number; lines: Fact[] };
  household: { is: boolean; line: string; ask?: string; controls: Action[] };
  remove: { line: string; control?: Action };
  problems: string[];
  offers: EngineOffer[];
  /** The link to sign in to the plan, on its provider's page; the key's own row on Keys and logins when it is not set. */
  links: Link[];
}
/** Settings' Agents tab: the presets, the household's default machine, and Add a preset's four combinations, each with its form. */
export interface AgentsView extends ViewBase {
  type: "agents"; version: string; empty?: string; noHousehold?: string;
  presets: PresetRow[];
  machine?: Form;
  add: { title: string; lead: string; combos: { id: string; engine: string; pays: "plan" | "key"; label: string; line: string; form: Form; efforts: PresetRow["efforts"] }[] };
  /** The preset a press was about, under its new ID when a save gave it one (EN04). */
  landed?: string;
}

/** Search messages (BD71): the words searched, and the messages they appear in, the newest first. */
export interface ChatsSearchView extends ViewBase {
  type: "chats-search"; query: string;
  hits: { id: string; chatId: number; chat: string; person: string; messageId: number; at: ISO; time: string; snippet: string }[];
  /** No message holds the words. */
  empty?: string;
  /** More matched than are shown. */
  hint?: string;
}

export type View = StatusView | ChatsView | ChatView | WorkersView | WorkerView | MachinesView | SettingsTabView | AgentsView
  | KeysView | ProviderView | PeopleView | PersonView | PersonAddView | PluginsView | BackupView | LogsView | ChatsSearchView;

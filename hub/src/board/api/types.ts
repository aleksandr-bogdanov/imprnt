// The Board's API contract, version 1 (BD61 to BD67): the shapes a program such as the Mac app reads and presses with.
// Every string a person reads is a catalog line or a value; every repeated thing has a stable id; `ISO` is an ISO-8601
// UTC string. A program decodes an unknown `type` of view, input or control as unsupported and opens the same Board
// path in the browser instead.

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
  /** Ask yes first, in these words. */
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
  kind: "text" | "choice" | "segmented" | "number" | "switch" | "textarea";
  /** Current; a switch is ["on"] or []. */
  value: string[];
  choices?: { value: string; label: string }[];
  /** Offered; any value may be typed. */
  suggestions?: { value: string; label?: string }[];
  unit?: string; min?: number; max?: number; placeholder?: string; help?: string;
  /** After Show current values: what was typed, shown beside (BD56). */
  typed?: string;
  changed?: boolean;
}
export interface Form {
  id: string; title: string; about?: string; lines?: string[]; inputs: Input[]; submit: Action;
  /** The settings version the form was read with; kept with a draft until submit (MA12 BD68). */
  version?: string;
  /** Sent at once when a choice is picked, with no Save button: each choice of its one segmented input is a press. */
  pick?: boolean;
}
export interface Fact { id: string; label: string; value: string; state?: State; meter?: number; pill?: string; hint?: string; link?: Link }
export interface Item {
  id: string; title: string; subtitle?: string; state?: State; stateLine?: string;
  lines?: string[]; facts?: Fact[]; folded?: string[]; controls: Control[];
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
  /** The Grafana questions Status shows: ids "grafana:<uid>:<version>". */
  asks?: Item[];
  /** One item per chat with a cut-off turn waiting: id "cutoff:<chat id>". */
  cutOff?: { unread?: string; empty?: string; items: Item[] };
  /** v1: name, and a link to /providers/<id> in the browser. */
  providers?: { unread?: string; empty?: string; items: Item[] };
  /** Facts: runner, memory (meter, pill), chats, load (hint), disk, temperature, last report. */
  machines?: { unread?: string; empty?: string; items: Item[] };
  /** Items: id "cost:<chat id>". */
  costs?: { title: string; total?: string; about?: string; unread?: string; empty?: string; priced: Item[]; none?: { title: string; items: Item[] } };
  history?: { unread?: string; empty?: string; rows: { id: string; at: ISO; time: string; kind?: string; words: string; times?: string }[]; older?: string };
  /** The gap count line. */
  foot?: string;
}

export interface ChatRow {
  id: string; chat: number; name: string; person: string; platform: string; server?: string;
  state: { line: string; state: State }; runsOn: string; runsOnMore: string[]; switching?: string;
  last: When | null; lastLine: string;
  /** Reopen on archived rows. */
  controls: Control[];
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
}

export interface Message {
  id: string; message: number; at: ISO; day: string; time: string; who: string;
  hub: boolean; cut: boolean; cutMark?: string;
  /** Markdown-lite, resolved as the page resolves it: names for mentions, worded stamps; bold, code, strike and blocks kept. */
  text: string;
  answer?: { who: string; text: string };
}
export interface ChatView extends ViewBase {
  type: "chat"; chat: number; name: string; crumb: Link;
  state: { line: string; state: State; asOf?: string; readAgain?: Link };
  /** Stop (while running), Resume or Reopen, Restart (and its line). */
  head: Control[]; headAbout?: string;
  /** Channel gone and Reconnect, cut-off turns, out of touch, the archived note, moves with Cancel. */
  needs: Item[];
  agent?: { form: Form; now: string; presses: Control[]; about?: string };
  progress: Form;
  setup: { title: string; facts: Fact[]; permissions?: { label: string; list: string[] }; servers?: { label: string; list: string[] } };
  change: Form;
  compaction: Form;
  /** When it is harvested, the current choice pressed and what it does, and its own longer time limit (HV05 HV15). */
  harvest: { form: Form; now: string; limit: Form };
  /** v1: the person's tools on their Settings page, in the browser. */
  tools?: Link;
  downloads?: Item[];
  history: { title: string; empty?: string; messages: Message[]; older?: string; newest: boolean; moved?: { line: string; link: Link } };
  slowest: { title: string; empty?: string; items: { id: string; took: string; text: string; times: string; said: string[]; nothing?: string }[] };
}

export type View = StatusView | ChatsView | ChatView;

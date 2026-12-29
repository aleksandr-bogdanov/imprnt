import type { Action, Control, Form, ISO, Item, Link, ProviderUsage, State, ViewBase } from "./types.ts";

// The API's views of Settings' Keys and logins and People tabs, a person's page, Add a person, and a provider's page
// (BD61 BD62 SE12 SE13 SE15 LG10 LG20 LG30 LG38 EN07 X26 PL06 BD49 BD60): the same rows and presses as those pages,
// each worded line beside the values a program sorts and formats itself.

/**
 * A secret on one holder, as Keys and logins lists it (SE12): `secret` its name in the store, `title` its name as it
 * stands alone, `where` whose it is and where it is held. `group` is the Board's group for it, Needs you first;
 * `section` the group of its kind, set or not. `setBy` is install, join, board, sign-in or account:<account>.
 * `tool`: a person's tool login or key, which their page sets.
 */
export interface SecretRow {
  id: string; secret: string; kind: string;
  group: "needs" | "keys" | "apps" | "plans" | "tools" | "internal";
  section: "keys" | "apps" | "plans" | "tools" | "internal";
  title: string; where: string; owner: string; personId?: number;
  holder: string; holderName: string;
  setAt: ISO | null; setBy: string | null; setLine: string;
  usedBy: string[]; usedLine: string;
  server?: string;
  /** Show while a value is there to show, Remove while it is set (SE13 SE15). */
  controls: Control[];
  /** Save, or Change once set: the value typed (SE06 SE14). */
  set?: Form;
  tool?: { personId: number; tool: string; line: string };
}

/** A plan login the Board sets (LG02): its engine, whose it is (none: everyone), and its machines (none: every machine). */
export interface PlanLoginRow {
  id: string; engine: string; engineName: string; personId?: number; person: string; machines: string[];
  /** The provider's page it signs in on: /providers/<provider>. */
  provider: string;
  line: string;
  remove: Action;
}

/** Keys and logins (SE12 SE13 SE15 LG02). `confirm` follows a first Remove: every user, and Remove again; `shown` follows Show, once (MA15). */
export interface KeysView extends ViewBase {
  type: "keys"; unread?: string; empty?: string;
  groups: { id: string; title: string }[];
  secrets: SecretRow[];
  planLogins: { title: string; about: string; empty?: string; items: PlanLoginRow[]; add: Form };
  confirm?: { secret: string; line: string; users: string[]; control: Action };
  shown?: { secret: string; title: string; value: string };
}

/**
 * One machine's login of a plan (LG09 LG41): its state in a few words, why the last sign-in failed, and the press that
 * starts one. `pending`: a sign-in on its way, with Cancel, and once its machine has it, the page to open and either
 * the code Claude's page shows, to paste, or the code Codex shows, to type there. `checking`: its code was just sent.
 */
export interface ProviderLogin {
  id: string; machine: string; login: string; personId?: number; person?: string;
  state: State; line: string; failed?: string;
  pending?: { id: number; state: "asked" | "running" | "waiting"; checking: boolean; link?: string; code?: string; codeLine?: string; codeForm?: Form; cancel?: Action };
  controls: Control[];
}

/**
 * A provider's page (LG10 LG17 LG20): its use as values, what that use means, each machine's login, and its use by day
 * in the household's zone. While a login is on its way it asks to be read again every 3 seconds, as its page's script
 * watches it.
 */
export interface ProviderView extends ViewBase {
  type: "provider"; id: string; provider: string; engine: string | null; key: string | null; name: string;
  usage: ProviderUsage;
  notes: { login?: string; line: string }[];
  machinesTitle?: string; loginsEmpty?: string;
  logins: ProviderLogin[];
  usageTitle: string; usageEmpty?: string;
  days: { day: string; turns: number; tokens: number; cost: number | null; plan: boolean; line: string }[];
}

/** A person on the People tab (EN07 EN08): what their new chats run on, in words and as values, and their open chats. */
export interface PersonRowView {
  id: string; personId: number; name: string; app?: "discord" | "telegram"; appLine?: string;
  runsOn: string; pill?: string; own: boolean; none: boolean; setup?: string; machine?: string;
  openChats: number;
  /** Why their vault has not joined the shared notes yet. */
  needs?: string;
  /** Back to the household default, where they have their own. */
  controls: Control[];
}

export interface PeopleView extends ViewBase {
  type: "people"; unread?: string; empty?: string; addLabel: string;
  people: PersonRowView[];
}

/** A person's tool login or key (LG30 LG33 LG38 LG41): its state, its sign-in on its way with the page to open, its press, and a key tool's key. */
export interface ToolLogin {
  id: string; personId: number; tool: string; url: string; login: "sign-in" | "key";
  state: State; line: string; setAt?: ISO;
  waiting?: { link: string | null; linkLabel: string };
  controls: Control[];
  key?: Form;
}

/** An instruction of a person (PL06 PL22): where it is on, its switch for all their chats and for each chat, and Edit. */
export interface InstructionItem {
  id: string; name: string; kind: string; kindLine: string; where: string;
  all: Form;
  chats: { id: number; chat: string; form: Form }[];
  edit: Form;
}

/**
 * A person's own page (BD60 EN07 EN32 X26 HV31 CO07 LG38 PL06): their name, Runs on saved together, quiet hours with the
 * late limits folded, harvest, councils, tools and instructions. Each group's form title is its heading.
 */
export interface PersonView extends ViewBase {
  type: "person"; personId: number; name: string; about: string; needs?: string;
  rename: Form;
  runsOn: { form: Form; note?: string; only?: string; login: { line: string; link: Link } };
  quiet: { form: Form; hint: string; limits: { title: string; about: string; names: string[] } };
  harvest: Form;
  councils: Form;
  tools: { title: string; about: string; https?: string; logins: ToolLogin[]; entries: { id: string; tool: string; url: string; how: string; line: string; remove: Action }[]; add: Form };
  instructions: { title: string; about: string; over?: string; old?: string; empty?: string; unread?: string; items: InstructionItem[]; add?: Form };
}

/** A row of a settings list: its name, and beside it the menu of `form` called `input`, or fixed `words`, with a `line` under that; the input of `form` called `text`, which holds its text; and what takes it off the list. */
export interface SettingsRow { id: string; name: string; input?: string; words?: string; line?: string; text?: string; remove?: Action }
/**
 * One list (PG12). `form` holds the menu and the text of each row, and is sent whole after a change of any of them. An
 * input with a `when` belongs to that value of its row's menu. A list that is 1 long text has no rows, and `text` names
 * its input. `columns`: the heading over the names, over what each gets, and over the texts; a list with 1 has only
 * texts. `empty` stands in the place of no rows. `add` is the form for a new row, `pick` one of ticks for things that are
 * there already. `item` is the thing of the settings it belongs to, which a program opens it from with `button`;
 * `open`: it opens by itself.
 */
export interface SettingsList {
  id: string; tab: string; item?: string; button?: string; open?: boolean; lead?: string; columns: string[]; rows: SettingsRow[]; text?: string;
  empty?: { title: string; line: string; /** The system's picture a program draws over it. */ symbol?: string };
  form?: Form; lines: string[]; add?: Form; pick?: Form;
}
/** Lists under one heading, one shown at a time. `symbol`: the system's picture a program draws before each name. One that belongs to no item is opened with `button` after the form called `form`, with `about` under it. */
export interface SettingsTable { title: string; symbol?: string; lists: SettingsList[]; form?: string; button?: string; about?: string }

/** A plugin's settings for one person, as it declares them (PG06): things with a state and their forms, forms shown open, lists, and forms for something new behind a button. `table`: the first of `tables` for a program that knows only one, with a heading over the names and one over the menus. */
export interface PluginSettingsView { about?: string; empty?: string; items: (Item & { forms?: Form[] })[]; forms: Form[]; tables?: SettingsTable[]; table?: SettingsTable & { columns: string[] }; add: Form[] }

/**
 * One plugin (PG02 PG03 PG06): its switch, sent as it changes; `line` what it says while it is off or broken; `source`
 * where a private one comes from; its settings for each person, none while it is off. A broken one has no switch.
 */
export interface PluginRowView {
  id: string; name: string; about: string; on: boolean; own: boolean; state: State; line: string | null; source?: string;
  /** What it says on Status, as one line. */
  now?: string;
  switch?: Form;
  people: { personId: number; person: string; settings: PluginSettingsView }[];
}
export interface PluginsView extends ViewBase { type: "plugins"; about: string; unread?: string; empty?: string; noSettings: string; plugins: PluginRowView[] }

/** Add a person (BD49): the chat app, its account and server, a name and a vault; the bot's invite link once Add gives one. */
export interface PersonAddView extends ViewBase {
  type: "person-add"; about: string; form: Form;
  invite?: { label: string; url: string };
}

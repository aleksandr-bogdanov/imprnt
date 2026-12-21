import type { Action, Form, ISO, Link, State, ViewBase, When } from "./types.ts";

// The API's views of the Backup page and the Logs page (BD61 BD62 BD66 BK04 BK06 BK12 BK15 BK18 BK21 BK39 BK40 BD57): the
// same rows and presses as those pages, each worded line beside the values a program sorts and formats itself.

/**
 * One machine's archive at the active destination: when its last good copy was made, of which kind, and how many
 * copies of it are kept. `line` words its state only when it is not the normal one: no good copy yet, or late (BK23).
 * `controls`: the Retry of that machine's failed daily or full copy (BK21).
 */
export interface BackupArchiveRow {
  id: string; machine: string; machineName: string; archive: "notes" | "chats";
  lastGood: ISO | null; kind: "daily" | "full" | null; kept: number;
  state: State; line?: string;
  controls: Action[];
}

/** A failed action, as the page words it, with its Retry naming that one failure (BK21 BK32). */
export interface BackupFailure { id: string; machine: string; work: string; line: string; control: Action }

/** A copy a file is restored from (BK15 BK35), named as the picker names it. */
export interface BackupCopy { id: number; line: string; machine: string; machineName: string; archive: "notes" | "chats"; kind: "daily" | "full"; at: ISO; destination: string }

/**
 * The Backup page (page 214). `destination` is absent until one is set up, when `none` says so. `pick` sets up a
 * destination or switches to another, or connects Yandex Disk, whose sign-in runs in the browser and whose address
 * comes back in `signin.form`. `ticks` and `settings` are forms a program applies as they change. `restore` lists the
 * copies; `picked` is the copy asked for with `?copy=`, its files and, with `&history=1`, its chat history, each null
 * when a read again did not read the archive (BD65). `recovery` answers Show recovery file or a setup, once (MA15).
 */
export interface BackupView extends ViewBase {
  type: "backup";
  failures: BackupFailure[];
  none?: { line: string; about: string };
  destination?: { name: string; line: string; switching?: string; bothOff?: string; keeps: string; kept: string; controls: Action[] };
  archives: BackupArchiveRow[];
  pick: {
    title: string; about: string; form?: Form; empty?: string; yandex?: Action;
    signin?: { link: Link; form: Form }; signedIn?: string;
  };
  ticks?: Form;
  /** The machines of the ticks' grid, in order; each input of `ticks` is named `<machine>:<notes|chats|settings>`. */
  grid: { machine: string; name: string }[];
  settings: Form;
  restore: {
    title: string; about: string; lines: string[]; copies: BackupCopy[];
    picked?: {
      copy: number; machine: string | null; archive: string | null;
      files: { file: string; shown: string; control: Action }[] | null; empty?: string;
      read?: Link; recovery?: Action;
      history?: { title: string; unavailable?: string; rows: { name: string; at: When; text: string; answer?: string }[] } | null;
    };
  };
  recovery?: { title: string; line: string; text: string; keys: { archive: "notes" | "chats"; value: string }[] };
}

/** The Logs page (BD66): the logs it offers by name, the one shown, its newest lines, and when it was read. */
export interface LogsView extends ViewBase {
  type: "logs";
  logs: { id: string; label: string; link: Link }[];
  log: string; heading: string; empty?: string;
  entries: string[];
  readAt: ISO;
}

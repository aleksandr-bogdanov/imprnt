import { board } from "./entry.ts";

// The catalog's lines of the Board's Workers, Backup, Plugins, Shared notes, Secrets and Tools pages, as the redesign draws them: part of the one text catalog, which spreads
// them into its own (X18).

export const BOARD_PAGES_LINES = {
  // Logs (BD66): the main machine's Hub log and its programs' logs, one at a time.
  navLogs: board("Logs"),
  logsNewest: board("Newest {n} lines of {log} at {time}."),
  logsEmpty: board("This log is empty."),
  logHub: board("Hub"),
  // Workers (WK15 WK16 WK17).
  workersAbout: board("Workers run background tasks for a chat and post the result when finished."),
  workersRunningOne: board("1 worker running"),
  workersRunningMany: board("{n} workers running"),
  workerCommandsOne: board("1 command"),
  workerCommandsMany: board("{n} commands"),
  workerNoResultYet: board("Still running, no result yet."),
  workerResultMore: board("Show full result"),
  workerFactTask: board("Task"),
  workerFactChat: board("Chat"),
  workerFactSetup: board("Preset"),
  workerFactMachine: board("Machine"),
  workerFactCost: board("Cost"),
  workerFactTokens: board("Tokens"),
  workerFactStarted: board("Started"),
  workerFactEnded: board("Ended"),
  councilSeatRow: board("{seat}: {state}"),
  workersWaitingCount: board("{n} waiting workers"),
  workersFinishedAndCouncils: board("Completed workers and councils"),
  workerLine: board("{chat} · {name} · {setup} · {machine} · {state} · {cost}"),
  workerFactName: board("Name"),
  workerCostShort: board("${amount}"),
  councilSeatNumbered: board("Seat {position}, {setup}"),

  // Hub plugins (PL01 PL06).
  pluginPerChat: board("Chosen per chat ({n} chats customised)"),
  pluginEachChat: board("Chosen per chat"),
  pluginNameTaken: board("{name} already exists. Edit it or choose a different name."),
  pluginEdit: board("Edit"),

  // Backup (BK04 BK06 BK15 BK20).
  backupNoneAbout: board("Backups copy notes and chats from every machine each night so you can restore them if needed."),
  backupNoRemote: board("No backup destination set up. Connect Yandex Disk to begin."),
  backupNoOtherRemote: board("No other destination available. Connect Yandex Disk to add one."),
  backupSettingsHeading: board("Backup settings"),
  backupSetupHeading: board("Setup"),
  backupConfirmRestore: board("Restore {file} from this backup? If the file already exists, the restored copy will include the date."),
  backupUnitCopies: board("backups"),
  backupUnitMinutes: board("minutes"),
  backupUnitDays: board("days"),
  backupUnitHours: board("hours"),
  backupBothCopies: board("{machine}: notes and chats last backed up {time}."),
  backupLate: board("{machine}: no {archive} backup since {time} (over {hours} hours ago)."),
  backupRestoreCopyAt: board("{machine}: {archive}, {kind} from {time}, on {destination}"),
  backupFilesNone: board("Could not list files in this backup. Try another backup or reload in a minute."),
  backupRecoveryMissing: board("No recovery file found on this machine."),

  // Shared notes' rules (SZ07).

  // Secrets (SE12 SE15).
  secretUsedCount: board("Used in {n} places"),
  secretUsedCountOne: board("Used in 1 place"),
  secretKeep: board("Keep"),
  buttonHide: board("Hide"),
  secretLoginWhere: board("Sign in on {person}'s page"),
  secretLoginChange: board("Update login on {person}'s page"),
  secretDiscordServer: board("Discord server: {server}"),

  // Tool logins (LG30 LG33 LG38).

  // Empty pages, the dashboards, not found.
  watchersAbout: board("Watchers check a source on a schedule and post updates to a chat."),
  watchersNotInVersion: board("Watchers are not available in this version of the Hub."),
  pageTryAgain: board("Reload the page in a minute. If the problem continues, check Status."),
  dashboardsAbout: board("Grafana charts showing Hub activity, reply speed, costs, and machine health over time."),
  notFoundAbout: board("Page not found. The link may be outdated or incomplete."),
  dashboardsDown: board("Grafana is not responding, so charts are unavailable. Check Status for details."),
};

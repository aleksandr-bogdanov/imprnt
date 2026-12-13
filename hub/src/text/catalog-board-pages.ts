import { board } from "./entry.ts";

// The catalog's lines of the Board's Workers, Backup, Plugins, Shared notes, Secrets and Tools pages, as the redesign draws them: part of the one text catalog, which spreads
// them into its own (X18).

export const BOARD_PAGES_LINES = {
  // Workers (WK15 WK16 WK17).
  workersAbout: board("A worker is a task a chat hands off to run on its own. Its chat gets the result when it is done."),
  workersRunningOne: board("1 worker running"),
  workersRunningMany: board("{n} workers running"),
  workerCommandsOne: board("1 command"),
  workerCommandsMany: board("{n} commands"),
  workerNoResultYet: board("No result yet: it is still at work."),
  workerResultMore: board("Show the whole result"),
  workerFactTask: board("Task"),
  workerFactChat: board("Chat"),
  workerFactSetup: board("Setup"),
  workerFactMachine: board("Machine"),
  workerFactCost: board("Cost"),
  workerFactTokens: board("Tokens"),
  workerFactStarted: board("Started"),
  workerFactEnded: board("Ended"),
  councilSeatRow: board("{seat}: {state}"),
  workersWaitingCount: board("{n} waiting"),
  workersFinishedAndCouncils: board("Finished workers and councils"),
  workerLine: board("{chat} · {name} · {setup} · {machine} · {state} · {cost}"),
  workerFactName: board("Name"),
  workerCostShort: board("${amount}"),
  councilSeatNumbered: board("Seat {position}, {setup}"),

  // Hub plugins (PL01 PL06).
  pluginPerChat: board("Each chat ({n} with their own choice)"),
  pluginEachChat: board("Each chat"),
  pluginNameTaken: board("{name} already exists. Change it under Edit, or pick another name."),
  pluginEdit: board("Edit"),

  // Backup (BK04 BK06 BK15 BK20).
  backupNoneAbout: board("A backup copies every machine's notes and chats to one destination each night, so they can be brought back if a machine is lost."),
  backupNoRemote: board("No destination is ready yet. Connect Yandex Disk to start."),
  backupNoOtherRemote: board("No other destination is ready. Connect Yandex Disk to add one."),
  backupSettingsHeading: board("Backup settings"),
  backupSetupHeading: board("Setup"),
  backupConfirmRestore: board("Restore {file} from this copy? If the file still exists, the restored one is put beside it with a date."),
  backupUnitCopies: board("copies"),
  backupUnitMinutes: board("minutes"),
  backupUnitDays: board("days"),
  backupUnitHours: board("hours"),
  backupBothCopies: board("{machine}: the last good notes and chats copies were made {time}."),
  backupLate: board("{machine}: no good {archive} copy since {time}, longer than {hours} hours."),
  backupRestoreCopyAt: board("{machine}: {archive}, {kind} of {time}, at {destination}"),
  backupFilesNone: board("No files to restore could be listed for this copy. Try another copy, or open the page again in a minute."),
  backupRecoveryMissing: board("No recovery file was found on this machine."),

  // Shared notes' rules (SZ07).
  zoneRulesLater: board("Once they are, this page holds the rules for what goes into the household's shared notes."),

  // Secrets (SE12 SE15).
  secretUsedCount: board("Used in {n} places"),
  secretKeep: board("Keep it"),
  secretsUnsetCount: board("{n} not set"),
  buttonHide: board("Hide"),
  secretLoginWhere: board("Log in on the Tool logins page"),
  secretLoginChange: board("Change the login on the Tool logins page"),
  secretDiscordServer: board("Discord server: {server}"),

  // Tool logins (LG30 LG33 LG38).
  toolsAbout: board("The tools people's chats use that sign in to an account or take a key. Log in, change the account or save the key here."),
  toolsAddWhere: board("A tool is added to a person on the Settings page."),

  // Empty pages, the dashboards, not found.
  watchersAbout: board("A watcher checks one source on a schedule, such as app errors or a market search, and tells a chat what is new."),
  watchersNotInVersion: board("Watchers are not in this version of the Hub yet."),
  pageTryAgain: board("Open the page again in a minute. If it stays like this, Status says what is wrong."),
  dashboardsAbout: board("Charts of the Hub over time: today's answers, how fast they came, what they cost and how the machines are. Grafana draws them; open it for the whole view."),
  notFoundAbout: board("Nothing is at this address. The link may be old or cut short."),
  dashboardsDown: board("Grafana is not answering, so no charts show here. Status says why."),
};

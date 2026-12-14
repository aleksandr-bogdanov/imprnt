// The Hub's text catalog: every line the Board and the CLI show, in one place, each with a slot for its translations
// (X18 X22). A line is a template whose {slots} are filled by `line`. A line marked `cli` is shown only at the CLI, whose
// reader is at the CLI already, so it may name a command, a flag or a file (X03). A line marked `gap` says a step the
// Hub has no button for yet; showing one on the Board adds one to the Board's gap count (X03).

import { board, cli, cliGap, gap, type Entry } from "./entry.ts";
import { CHAT_LINES } from "./catalog-chats.ts";
import { CUTOFF_LINES } from "./catalog-cutoff.ts";
import { SESSION_LINES } from "./catalog-sessions.ts";
import { SLOT_LINES } from "./catalog-slots.ts";
import { MACHINE_LINES } from "./catalog-machines.ts";
import { LOGIN_LINES } from "./catalog-logins.ts";
import { VOICE_LINES } from "./catalog-voice.ts";
import { SYNC_LINES } from "./catalog-sync.ts";
import { ZONE_LINES } from "./catalog-zone.ts";
import { TOOL_LINES } from "./catalog-tools.ts";
import { BACKUP_LINES } from "./catalog-backup.ts";
import { WORKER_LINES } from "./catalog-workers.ts";
import { MESSAGE_LINES } from "./catalog-messages.ts";
import { PLUGIN_LINES } from "./catalog-plugins.ts";
import { COUNCIL_LINES } from "./catalog-councils.ts";
import { REPAIR_LINES } from "./catalog-repair.ts";
import { GRAFANA_LINES } from "./catalog-grafana.ts";
import { SECRET_LINES } from "./catalog-secrets.ts";
import { BOARD_STATUS_LINES } from "./catalog-board-status.ts";
import { BOARD_SETTINGS_LINES } from "./catalog-board-settings.ts";
import { BOARD_RAIL_LINES } from "./catalog-board-rail.ts";
import { BOARD_CHATS_LINES } from "./catalog-board-chats.ts";
import { BOARD_PAGES_LINES } from "./catalog-board-pages.ts";

const LINES = {
  ...VOICE_LINES,
  // The CLI (IH24).
  usage: cli([
    "imprnt Hub: the household's chats, on top of imprnt Core.",
    "",
    "  imprnt hub install [stage]     install the Hub on this machine; a stage installs one part: database, vaults, zone, services, grafana or voice",
    "  imprnt hub uninstall           remove this machine’s Hub services; keep its data",
    "  imprnt hub check               run the Hub's check and print its warnings",
    "  imprnt hub board               start the Board",
    "  imprnt hub chats               run the household's chats: read Discord and Telegram, answer, post",
    "  imprnt hub mcp                 serve the Hub's own MCP tools over stdio, for an engine",
    "  imprnt hub restore --recovery <file> [--machine <name>]   bring this machine back from the backup, with the recovery file",
    "",
    "  --home <folder>                the Hub's home (settings, passwords, logs); IMPRNT_HUB_HOME sets it too",
  ].join("\n")),
  unknownCommand: cli("imprnt hub: {word} is not a command. Use one of: {words}."),
  noHome: cli("imprnt hub: no Hub home given. Pass --home <folder> or set IMPRNT_HUB_HOME."),
  badArgument: cli("imprnt hub: {word} is not an argument of {command}."),
  mcpUnknownTool: cli("{tool} is not a tool of the Hub."),
  mcpBadRequest: cli("one JSON-RPC object per line"),
  failed: cli("{reason} [{code}]"),
  chatsRunning: cli("chats: running, on {apps}."),

  // Page 200, the install.
  uninstallServicesDone: cli("uninstall: this machine’s Hub services were removed. Its data is kept."),
  uninstallHelperMissing: cli("Uninstall stopped: the Mac service helper is missing. Run imprnt hub install services with an administrator, then retry uninstall."),
  uninstallHelperRefused: cli("Uninstall stopped: this Mac no longer lets the Hub run its service helper without a password. Run imprnt hub install services with an administrator, then retry uninstall. Nothing was changed."),
  uninstallForeignOwner: cli("Uninstall stopped: a service, container or network with the Hub's name belongs to another Hub home or another program, and only its owner can remove it. Uninstall that Hub home or remove the other program's part, then retry uninstall. Nothing was changed."),
  uninstallLoginEdited: cli("Uninstall stopped: the Docker Desktop login agent {file} was changed after this Hub wrote it. Delete it if nothing else needs it, then retry uninstall. Nothing was changed."),
  uninstallDockerKept: cli("uninstall: left the Grafana Docker parts {parts} in place, because they do not use this Hub home's data; another Hub home may still use them."),
  uninstallLoginKept: cli("uninstall: left the Docker Desktop login agent {file} in place, because it was not written for this Hub home; another Hub home may still use it."),
  installWindows: cli("install: Windows is not part of the Hub. Install it on a Mac or a Linux machine. Nothing was changed."),
  installTailscaleDown: cli("install: Tailscale is not up on this machine, and the Hub needs it. Start Tailscale, then run the install again. Nothing was changed."),
  installAsk: cli("install: is this the main machine of a new household, or an added machine? Answer main or added:"),
  installNoAnswer: cli("install: answer main or added. Nothing was changed."),
  installUnknownStage: cli("install: {stage} is not a stage. Use one of: {stages}."),
  installDry: cli("install preview: nothing will be changed. A normal install checks Tailscale and required programs, then asks whether this is a main or added machine."),
  installDryDatabase: cli("On a main machine, create the missing database, tables and logins; keep existing data."),
  installDryVaults: cli("Create missing vaults for the household’s people; an added machine fetches their copies from the main machine."),
  installDryZone: cli("Join each person’s vault to the household’s shared notes."),
  installDryServices: cli("Write the Hub’s service definitions with this machine’s program search path."),
  installDryGrafana: cli("Offer Docker if missing, then install the household’s Grafana."),
  installDryVoice: cli("Offer the optional voice-note recognizer."),
  installMissing: cliGap("install: {program} is not on this machine, and the Hub needs it. Install {program}, then run the install again: the install has no step for it yet. Nothing was changed."),
  installStartLater: cli("install: starting the {stage} stage's programs comes in a later build, so it changed nothing."),
  installDatabaseMade: cli("install: made the Hub's database in {folder}."),
  installDatabaseReady: cli("install: postgres schema ready; existing store settings unchanged."),
  installPasswordsSet: cli("install: {logins} had no password. Each has one now, in its own file in {folder}."),
  installServicesWritten: cli("install: wrote the services {labels} into {folder}."),
  installServicesSame: cli("install: the services {labels} in {folder} are already as they should be."),
  installModelKeyAsk: cli("install: {setup} is paid per token on OpenRouter. Paste an OpenRouter key from an account with credit; no Claude or ChatGPT subscription is needed:"),
  installModelNoKey: cli("install: no OpenRouter key was given. Set it on the Board with credit on its account before using this agent setup."),
  installModelKeySet: cli("install: the OpenRouter key is saved. Usage is paid from its account's credit."),
  installSettingsHeader: cli("install: every setting has a value already. Change any of them now, or later on the Board:"),
  installSettingRow: cli("  {setting}: {value}. {about}"),
  installSettingAsk: cli("install: type a setting's name to change it, or press Enter to keep them as they are:"),
  installSettingUnknown: cli("install: {word} is not a setting. Type one of the names above, or press Enter."),
  installSettingValue: cli("install: the new value of {setting}:"),
  installSettingSaved: cli("install: {setting} is now {value}."),
  installSettingRefused: cli("install: {setting} was not changed: {reason}"),
  programMissingWhat: board("{program} is not installed; the Hub needs {minimum} or newer."),
  programUnreadWhat: board("The version of {program} could not be read; the Hub needs {minimum} or newer."),
  programOldWhat: board("{program} {version} is too old for the Hub's commands; {minimum} or newer is needed."),
  programVersionTodo: board("Install {program} {minimum} or newer on this machine, then run the check again."),
  installMissingList: cli("install: these programs are missing on this machine: {programs}. The commands that install them here:"),
  installCommand: cli("  {command}"),
  installRunAsk: cli("install: run these commands now? (y/n)"),
  installRunNo: cli("install: nothing was installed and nothing was changed. Install {programs}, then run the install again."),
  installRunFailed: cli("install: {command} failed. Nothing more was changed."),
  installPartRunFailed: cli("install: {command} failed, so {part} was not set up."),
  installDockerWaiting: cli("install: Docker Desktop is starting. The install waits for it to answer, at most two minutes."),
  installDockerStart: cli("install: Docker's service has to start now and at every boot. This command does that, and sudo asks for the administrator password:"),
  installNeedsTerminal: gap("The install has no step for entering an administrator password without a terminal. Run {command} by hand on this machine, then retry."),
  installServiceFailed: cli("install: the Hub's services could not be set up: {cause}. Run the install again."),
  installServiceRefused: cli("install: the Hub's services could not be set up: {cause}"),
  installStillMissing: cli("install: {programs} is still missing after the commands ran. Nothing was changed."),
  installApps: cli("install: which chat apps does the household use? Answer discord, telegram or both:"),
  installNoApps: cli("install: no chat app was named, so nobody was added yet. Run the install again to add the household's people."),
  installToken: cli("install: the bot token of {app}:"),
  installTokenRefused: cli("install: {app} refused that bot token. Nothing was saved for {app}."),
  installDiscordRestore: cli("install: the bot is no longer in {server}. Restore it with this invite link: {url}."),
  rightsNotJoined: board("The bot is not in {place}, so the Hub does not work there."),
  rightsInvite: board("Restore the bot with this invite link: {url}."),
  installDiscordInvite: cli("install: the bot is not in that Discord server yet. Invite it with this link: {url}. Then finish with Add a person on the Board, with the same account and server."),
  discordInviteLink: board("Invite Discord bot"),
  discordServerName: board("Discord · {server}"),
  installFolders: cli("install: Discord folders {chats} and {archive} are ready. Only the bot can write in archived chats."),
  installFirstPerson: cli("install: who runs this install? Your Discord account and server numbers, or Telegram account number:"),
  installNextPerson: cli("install: the next person's Discord account and server numbers, or Telegram account number:"),
  installBadAccount: cli("install: {answer} is not an account. For Discord write discord, the account number, then the server number; for Telegram write telegram and the account number."),
  installTakenAccount: cli("install: {answer} is {person}'s already."),
  installRepeatedAccount: cli("install: {answer} is named twice. Name each account once."),
  // The name a person is called by, the app's own as the default (IH26 IH27).
  installPersonName: cli("install: what name should the Hub use for this person? Press Enter for {name}:"),
  installPersonNameBad: cli("install: a name is one line of at most 100 characters, and does not start with a dash."),
  installPersonAdded: cli("install: {person} added: {accounts}, {chat}, vault {path}. Add another person? (y/n)"),
  installPeopleThere: cli("install: the household's people are added already: {people}."),
  installFolderThere: cli("its folder is there already, and no person's vault is ever taken over"),
  installVaultFailed: cli("install: the vault for {person} at {path} was not made: {reason}. Nothing more was added."),
  installVaultHad: cli("install: does {person} already have a vault on this machine? Press Enter to use the one Core keeps at {path} where it is, write another vault's folder, or write new for a new vault:"),
  installVaultRefused: cli("install: {path} was not used as {person}'s vault: {reason}."),
  installNamedNotMade: board("it is the vault a person named, so no new vault is made in its place"),
  // Why a folder a person named is not used as their vault (IH26 IH22).
  vaultNotFull: board("it is not a full path"),
  vaultNotThere: board("nothing is there"),
  vaultNotCore: board("it is not a Core vault: its settings, wiki and git folders must all be there, none of them a link, and its raw folder too where it has one"),
  vaultInHome: board("it is inside the Hub's own folder, or holds it"),
  vaultOthers: board("it is another person's vault on this machine"),
  vaultNoAccess: board("the Hub's account cannot read and write all of it"),
  vaultSetting: board("its git settings hold {setting}, which the sync does not work with"),
  vaultOtherLine: board("it is on another line of changes than {person}'s vault in the household"),
  vaultOtherNotes: board("it does not hold the first commit of {person}'s vault in the household, so its notes are others"),
  vaultGitOther: board("its git folder holds a link, borrows from another repository or names another copy to sync with"),
  vaultGitFailed: board("git could not read it"),
  vaultNoReference: board("the household's copy of {person}'s vault could not be reached"),
  installFoldersRefused: cli("install: Discord did not get the Chats and Archive categories ready in that server ({said}), so nothing was added. Check the bot's rights in that Discord server, then finish with Add a person on the Board."),
  installGeneralRefused: cli("install: Discord did not make the General for {person} ({said}), so nothing was added. Check the bot's rights in that Discord server, then finish with Add a person on the Board."),
  installFoldersNoAnswer: cli("install: Discord did not answer while the Chats and Archive categories were made ready in that server, so nothing was added. Finish with Add a person on the Board."),
  installGeneralNoAnswer: cli("install: Discord did not answer when asked to make the General for {person}, so nothing was added. Finish with Add a person on the Board."),
  installServerTaken: cli("install: that Discord server is {person}'s already. Each person has their own server, so this account was not added."),
  installGeneralThere: cli("install: that Discord server has a channel named general already. Use it as {person}'s General? Answer y to use it, or n to rename it general-old and make a new General:"),
  installNothingChanged: cli("install: nothing changed: everything was already in place."),
  installDone: cli("install: the Hub is installed on this machine."),
  installPartly: cli("install: the rest is in place, but the parts that failed above were not set up. Run the install again once they are fixed."),

  // The check at the CLI (BD16 IH20).
  checkClean: cli("check: no warnings."),
  checkWarning: cli("check: {what} {todo}"),
  checkFact: cli("  {fact}"),
  checkUnfinished: cli("check: the check did not finish: {reason}"),
  reasonUnexpected: cli("something went wrong that the Hub did not expect; the Hub's log has the details."),
  refuseWide: cli("imprnt hub: refusing to start the Hub: {part} would listen on {addresses}, wider than this machine's Tailscale address and the machine itself (rule IH20)."),
  refuseUninspected: cli("imprnt hub: refusing to start the Hub: the Hub's database may be running and would not say where it listens, so nothing shows it listens only on Tailscale and the machine itself (rule IH20)."),
  everyAddress: cli("every address"),
  refuseTailscale: cli("imprnt hub: refusing to start the Hub: Tailscale is not up on this machine, and the Board and the database start only after it (rule IH20)."),
  boardListening: cli("imprnt hub: the Board answers on {addresses}, port {port} number."),

  // Store and settings refusals the CLI shows.
  postgresMissing: cli("install: found no postgres programs ({program}). Install PostgreSQL 17 or set IMPRNT_HUB_PG_BIN to the folder that holds them."),
  postgresFailed: cli("install: {program} failed: {reason}"),

  // The Board: every page (BD06 BD10).
  title: board("imprnt Hub"),
  navStatus: board("Status"),
  navChats: board("Chats"),
  navWorkers: board("Workers"),
  navWatchers: board("Watchers"),
  navDashboards: board("Dashboards"),
  navBackup: board("Backup"),
  navSettings: board("Settings"),
  timesAre: board("Times are {zone}"),
  notFound: board("Not found"),
  notRecorded: board("not recorded"),
  // The Board's frame: the wordmark's word, the pages' and a long page's own index, and closing a notice.
  brandHub: board("Hub"),
  navPagesLabel: board("Pages"),
  tocLabel: board("On this page"),
  noticeDismiss: board("Dismiss"),

  // Status (BD15 to BD25).
  warningsHeading: board("Warnings"),
  noWarnings: board("No warnings."),
  providersHeading: board("Providers"),
  noProviders: board("No provider is set up yet."),
  machinesHeading: board("Machines"),
  historyOlder: board("Older history"),
  historyHeading: board("History"),
  noHistory: board("Nothing has happened yet at this log level."),
  storeUnreadable: board("This cannot be read now: the Hub's database does not answer."),
  gapCountUnreadable: board("How often steps the Board could not do for you were shown cannot be read now."),
  checked: board("Checked {time}"),
  neverChecked: board("Checked: not recorded"),
  checkAgain: board("Check again"),
  checkPressed: board("Checking. It takes about half a minute."),
  checkingNow: board("Checking now"),
  checkDidNotFinish: board("The check did not finish. Try again."),
  checkedAsOf: board("Checked: as of {machine}'s last check, {time}"),
  details: board("Details"),
  seen: board("Seen"),
  gapCount: board("Steps the Board could not do for you yet were shown {n} times."),
  machineRunner: board("Runner"),
  machineMemory: board("Memory"),
  machineMemoryValue: board("{used} GB used, {free} GB left, of {total} GB"),
  machineChats: board("Agents running"),
  machineLoad: board("Load"),
  machineLoadValue: board("{load} programs waiting, on average over the last minute"),
  machineDisk: board("Disk"),
  machineDiskValue: board("{used} GB used, {free} GB left, of {total} GB"),
  machineTemperature: board("Temperature"),
  machineLastReport: board("Last report"),
  atTime: board("{time}"),
  asOf: board("as of {time}"),
  historyRaised: board("Warning: {what}"),
  historyGone: board("Gone: {what}"),
  historySeen: board("Marked seen: {what}"),
  historyCheckRan: board("The check ran and found {count} warnings."),

  // The warnings H1's check raises (BD21 X07): what is wrong, then the one thing to do.
  settingsUnreadableWhat: board("The Hub's settings cannot be read. Automatic repairs are paused."),
  settingsUnreadableTodo: gap("Fix the settings file on the main machine: the Board cannot open it yet."),
  databaseSilentWhat: board("The Hub's database does not answer, so nothing new is recorded."),
  databaseSilentTodo: gap("Start the Hub's database on the main machine: the Board has no button for it yet."),
  databaseLoginTodo: gap("Run the Hub's install again on the machine whose login was refused, which gives it a new password: the Board has no button for it yet."),
  tailscaleDownWhat: board("Tailscale is not up on {machine}, so the other machines cannot reach the Hub."),
  tailscaleDownTodo: gap("Start Tailscale on {machine}: the Board has no button for it."),
  listensWideWhat: board("{part} listens on {addresses}, wider than Tailscale and the machine itself, so the Hub will not start."),
  listensWideTodo: gap("Set it to listen only on the machine's Tailscale address and the machine itself: the Board cannot change that yet."),
  partBoard: board("The Board"),
  partDatabase: board("The Hub's database"),
  reasonNotRunning: board("it is not running"),
  reasonLoginRefused: board("it refused this machine's login"),
  reasonNoAnswer: board("it did not answer"),
  factReason: board("Why: {reason}"),
  factAddresses: board("Listens on: {addresses}"),

  // The pages with nothing yet (BD06).
  noChats: board("No chats yet."),
  chatsItem: board("{chat}: {person}'s, on {platform}"),
  noWorkers: board("No workers yet."),
  noWatchers: board("No watchers yet."),
  noBackups: board("No backup is set up yet."),
  dashboardsOpen: board("Open the dashboards"),

  // Settings (BD43 BD46 BD47 BD56 X16).
  settingsSave: board("Save"),
  settingsSaved: board("Saved."),
  settingsStale: board("Not saved: the settings changed after this page was opened"),
  settingsNoStore: board("Not saved: the Hub's database does not answer, and every save waits its turn there."),
  settingsShowCurrent: board("Show current settings"),
  settingsCurrentShown: board("Someone saved these settings after you opened the page. What you typed is next to them: copy what you still want, then save."),
  settingsPreviousSetup: board("Previously selected setup (no longer available)"),
  settingsPreviousPerson: board("Previously selected person (no longer available)"),
  settingsTyped: board("You typed: {value}"),
  settingsCopy: board("Not saved: settings cannot be changed from this machine"),
  settingsUnreadableSave: board("Not saved: the settings cannot be read, and saving now would replace everything set in them."),
  settingsCopyNote: board("This machine holds a copy of the settings, which change on the main machine."),
  settingsBad: board("Not saved: {setting}: {reason}"),
  settingsFileOnly: board("Set at the install, in the Hub's settings file."),
  settingsNone: board("none"),

  settingAddress: board("Address"),
  settingAddressAbout: board("The Tailscale address the Board answers on."),
  settingAddressDefault: board("the machine's Tailscale address"),
  settingPort: board("Port"),
  settingPortAbout: board("The port the Board answers on."),
  settingOtherNames: board("Other names"),
  settingOtherNamesAbout: board("More host names the Board answers to, for example the machine's short name. Separate them with commas."),
  settingTimeZone: board("Time zone"),
  settingTimeZoneAbout: board("The zone every page shows its times in, for the whole household."),
  settingCheckEvery: board("Check every"),
  settingCheckEveryAbout: board("How often, in minutes, the check runs by itself and refreshes the warnings."),
  settingFreshCheckAfter: board("Fresh check after"),
  settingFreshCheckAfterAbout: board("How old, in minutes, the last check may be before opening Status starts a new one."),
  settingDashboards: board("Dashboards"),
  settingDashboardsAbout: board("The Grafana address the Board shows on its Dashboards page. Leave it empty for no Dashboards page."),
  settingLogLevel: board("Log level"),
  settingLogLevelAbout: board("How much the logs and the Board's history record: debug, info, warning or error."),

  settingFileWait: board("File wait"),
  settingFileWaitAbout: board("How long, in seconds, a message waits for its files before it goes on without them."),
  settingFastRead: board("Fast read"),
  settingFastReadAbout: board("How often, in seconds, a Discord chat with a recent message is read."),
  settingRecentFor: board("Recent for"),
  settingRecentForAbout: board("How long, in minutes, a Discord chat counts as recent after its last message."),
  settingSlowRead: board("Slow read"),
  settingSlowReadAbout: board("How often, in seconds, every other Discord chat is read."),
  settingHistoryHours: board("History hours"),
  settingHistoryHoursAbout: board("How many hours of the chat a fresh session reads."),
  settingHistoryMessages: board("History messages"),
  settingHistoryMessagesAbout: board("The fewest messages a fresh session reads, however old."),
  settingHistorySize: board("History size"),
  settingHistorySizeAbout: board("The most a fresh session reads, in percent of the model's context, newest first."),
  settingRetryStart: board("Retry start"),
  settingRetryStartAbout: board("The wait, in seconds, after the first failed post."),
  settingRetryMost: board("Retry most"),
  settingRetryMostAbout: board("The longest wait, in minutes, between two tries."),
  settingTriesBeforeTelling: board("Tries before telling"),
  settingTriesBeforeTellingAbout: board("Failed tries of a post before the person gets a line."),
  settingWhileWorking: board("While it works"),
  settingWhileWorkingAbout: board("Whether a working chat shows the status card or only a reaction: card or reaction."),
  settingAfterAnswer: board("After the answer"),
  settingAfterAnswerAbout: board("Whether the card stays whole, shrinks to one line, or goes once the answer landed: keep, line or remove."),
  settingDetail: board("Detail"),
  settingDetailAbout: board("How much of each step the card shows: off, actions, full, trail or everything."),
  settingEditPace: board("Edit pace"),
  settingEditPaceAbout: board("The least time, in seconds, between two routine edits of a card."),
  settingIdleTime: board("Idle time"),
  settingChannelRead: board("Channel read"),
  settingChannelReadAbout: board("How often, in seconds, the Hub reads Discord's channel list to see chats made, moved, renamed or deleted there by hand."),
  settingDeletePreviewTime: board("Delete preview time"),
  settingDeletePreviewTimeAbout: board("How long, in minutes, a delete preview works before it expires and erases nothing."),
  settingCompaction: board("Compaction"),
  settingCompactionAbout: board("When the Hub compacts a chat by itself, after a harvest: off; share and a percent of the model's room; size and a number of tokens; or quiet and the minutes the chat has been quiet. A preset whose room is not larger than the size compacts at the room less a tenth."),
  settingSuggestShare: board("Suggest share"),
  settingSuggestShareAbout: board("How full, in percent of the model's room, a chat's conversation gets before the chat suggests a compact once."),
  badCompaction: board("Write off, share and a percent, size and a number of tokens of at least one thousand, or quiet and a number of minutes."),
  settingIdleTimeAbout: board("How long, in minutes, without a step before the card says when the last step came."),
  badChoice: board("it takes one of these words: {choices}"),

  badMinutes: board("it takes a whole number of minutes, from {min} to {max} minutes"),
  badSeconds: board("it takes a whole number of seconds, from {min} to {max} seconds"),
  badHours: board("it takes a whole number of hours, from {min} to {max} hours"),
  badMessages: board("it takes a whole number of messages, from {min} to {max} messages"),
  badPercent: board("it takes a whole number of percent, from {min} to {max} percent"),
  badTries: board("it takes a whole number of tries, from {min} to {max} tries"),
  reservedHttpsPort: board("port {port} is reserved for HTTPS tool sign-ins; choose another Board port"),
  badPort: board("it takes a whole number from {min} to {max} for the port"),
  badZone: board("Enter a time zone, such as Europe/Berlin"),
  badLevel: board("it takes debug, info, warning or error"),
  badAddress: board("it takes an address such as 100.64.0.1, or nothing for the default"),
  badUrl: board("it takes an address that starts with http:// or https://, or nothing"),
  badName: board("Enter a host name, such as pantry-pi"),
  badSettingsFile: board("the settings file does not parse: {reason}"),
  badSettingsText: board("its text is broken"),
  badSettingsShape: board("it does not hold a list of settings"),
  settingProblem: board("{setting}: {reason}"),
  unknownSetting: board("The settings include an unknown setting"),
  badSettingKind: board("its value is neither a word nor a number"),

  // Page 207, engines and agent setups (presets).
  engineClaude: board("Claude Code"),
  engineCodex: board("Codex"),
  engineOpenCode: board("OpenCode"),
  presetNamed: board("{engine} {model}"),
  payPlan: board("a plan"),
  payKey: board("a key"),
  payPlanOrKey: board("a plan or a key"),
  whyNotPreset: board("it is not an agent setup"),
  whyUnknownPart: board("{name} is not part of an agent setup"),
  whyHelpers: board("its settings turn on the engine's own helpers, which the Hub keeps off"),
  whyEngine: board("its engine is not one the Hub runs: Claude Code, Codex or OpenCode"),
  whyModel: board("its model or provider is set up in a way its engine does not accept"),
  whyEffortName: board("its setup needs an effort name of 1 to 32 letters, digits, - or _"),
  whyPays: board("{engine} runs on {allowed}"),
  whyKeyOnPlan: board("it runs on a plan, so it names no key"),
  whyNoKey: board("it pays with a key but names none"),
  whyDescription: board("its description is not one line"),
  whyModelsNotClaude: board("only a Claude Code setup offers a list of models"),
  whyRoom: board("its room is not a whole number of tokens, at least 1 token"),
  presetBad: board("an agent setup cannot run: {reason}"),
  presetsTwice: board("{preset} is there twice"),
  presetMissing: board("{what} names an agent setup that is not there"),
  modelNotOffered: board("{model} is not one of the models {preset} offers"),
  badMachineName: board("the default machine of {person} is not a machine name"),
  badMcpServer: board("the MCP server {name} of {person} is not a program or an address under a name of its own"),
  badPeople: board("the defaults of each person are not set up the way the Hub reads them"),
  usesHousehold: board("the household's default agent setup"),
  usesPerson: board("the default agent setup of {person}"),
  presetInUse: board("Not removed: {uses} still use {preset}. Move them to another setup first"),
  presetNotAdded: board("Not added: {reason}."),
  presetThere: board("Not added: {preset} already exists"),
  presetAdded: board("Added {preset}."),
  presetRemoved: board("Removed {preset}."),
  presetGone: board("Not removed: that setup is already gone"),
  defaultNotSaved: board("Not saved: {reason}."),
  presetWordsNone: board("{words} names no agent setup. The household has: {presets}."),
  presetWordsMany: board("{words} fits more than one agent setup: {presets}. Name one by its description."),
  presetWordsPlanAndKey: board("{words} fits an agent setup on a plan and one on a key, so none is picked: {presets}. Name one by its description."),
  presetsHeading: board("Agent setups"),
  presetsAbout: board("Setups the chats run on, and how each is paid"),
  presetEngine: board("Engine"),
  presetModel: board("Model"),
  presetProvider: board("Provider"),
  presetEffort: board("How hard it thinks"),
  presetPays: board("Pays with"),
  presetKey: board("Key"),
  presetKeyAbout: board("The name of the key it pays with, when it pays with a key."),
  presetDescription: board("Name"),
  presetModels: board("Chats may switch to"),
  presetModelsAbout: board("More models a chat on a Claude Code setup may pick. Separate them with commas."),
  presetRoom: board("Context size"),
  presetRoomAbout: board("How many tokens the setup's model reads at once. A chat's history counts from it. Empty: 200000 tokens."),
  presetRoomValue: board("Room: {room} tokens"),
  presetPaysValue: board("{engine}, {model}, {provider}, effort {effort}, paid with {pays}"),
  presetAdd: board("Add"),
  presetAddHeading: board("Add a setup"),
  presetRemove: board("Remove"),
  householdHeading: board("Household default agent setup"),
  householdAbout: board("What a person's new chats and councils use when they have no default of their own."),
  noneSet: board("none"),
  peopleHeading: board("Each person's default"),
  personDefault: board("Default agent setup"),
  personModel: board("Default model"),
  personMachine: board("Default machine"),
  personHousehold: board("the household's default"),
  personQuietName: board("Quiet hours"),
  personLimitsName: board("Late limits"),
  personAckLimit: board("Seconds this person waits for the chat to take a message before its card says why"),
  personStartLimit: board("Seconds this person waits for the first step before its card says why"),
  personStepLimit: board("Seconds a chat may take no step before its card says why"),
  personDeliveryLimit: board("Seconds after the answer before a missing delivery shows as a late message"),
  chatProgressHeading: board("While it works and after the answer"),
  chatProgressAbout: board("This chat's own choices. Follow the default keeps the choice on the Settings page."),
  chatFollowDefault: board("Follow the default: {value}"),
  choiceCard: board("Status card"),
  choiceReaction: board("Reaction only"),
  choiceKeep: board("Keep card"),
  choiceLine: board("One line"),
  choiceRemove: board("Remove"),
  choiceOff: board("Off"),
  choiceActions: board("Actions"),
  choiceFull: board("Full"),
  choiceTrail: board("Trail"),
  choiceEverything: board("Everything"),
  chatStopHeading: board("The running turn"),
  chatStop: board("Stop"),
  chatStopSent: board("Stop was sent to the running turn."),
  chatNothingRuns: board("Nothing runs in this chat now."),
  personQuiet: board("Quiet hours, as {example}, in the household's time zone; empty for none. Meanwhile only answers to this person's own messages and the lines marked below reach them; the rest waits for the end."),
  personImportant: board("Sent during quiet hours too"),
  badQuiet: board("quiet hours are two times of day, as {example}"),
  typeStranger: board("A stranger wrote to the bot"),
  typeOutage: board("Telegram messages may be lost after an outage"),
  typeNotDelivered: board("An answer is not through yet"),
  typeMaybeLanded: board("An answer may show twice"),
  typeFileMissing: board("A file has not downloaded yet"),
  typeFileArrived: board("A late file arrived"),
  typeNoAnswer: board("A message got no answer"),
  typeOtherModel: board("An answer came from another model"),

  // The engine programs (IH16 EN21).
  engineInstallAsk: cli("install: install {program} for the Hub account on {machine}? It needs version {version} or newer. (y/n)"),
  engineInstallDeclined: board("{program} was not installed on {machine}. Its agent setups stay marked until it is ready."),
  engineInstallDone: board("{program} is installed on {machine} and meets the Hub's required version."),
  engineInstallFailed: board("{program} could not be installed on {machine}, or did not pass its version check. Try Install again."),
  engineInstallJob: board("Install {program}"),
  engineInstallButton: board("Install"),
  engineInstallYes: board("Yes, install"),
  engineInstallNo: board("No"),
  engineInstallConfirm: board("Install {program} on {machine} for the Hub account only? It needs version {version} or newer."),
  engineInstallWaiting: board("{program} is waiting to install on {machine}."),
  engineInstallRunning: board("{program} is installing on {machine}."),
  engineInstallUnknown: board("{program} has not been checked on {machine} yet."),
  engineInstallOld: board("{program} on {machine} needs an update to version {version} or newer."),
  engineMissingWhat: board("{program} is missing on {machine}, so chats on it cannot start."),
  engineMissingTodo: board("Install {program} on {machine} from its setup, under Settings, Agents."),
  engineOldWhat: board("{program} {version} on {machine} is older than the Hub runs, which is {oldest} or newer."),
  engineOldTodo: board("Update {program} on {machine} from its setup, under Settings, Agents."),
  engineUnreadWhat: board("{program} on {machine} did not say its version, so the Hub cannot tell whether it is new enough."),
  engineUnreadTodo: board("Reinstall {program} on {machine} from its setup, under Settings, Agents."),
  engineNewVersion: board("Chats on {machine} now run on {program} {version}. The Hub has not been tried on this version yet; the chats keep running on it."),

  // Why a turn ended without an answer: the fixed list of page 207.
  turnNoProgram: board("{program} is not installed on its machine"),
  turnTimeout: board("the engine did not start in time"),
  turnClosed: board("engine closed unexpectedly"),
  turnKeyMissing: board("its key {key} is not set up"),
  turnNotLoggedIn: board("{program} is not logged in on its machine"),
  turnKeyRefused: board("its model provider refused the key; set the key again on the Board"),
  turnKeychainLocked: board("the keychain is locked; unlock that Mac"),
  turnProviderFailed: board("its model provider could not complete the request"),
  turnProviderReason: board("its model provider could not complete the request: “{reason}”"),
  turnEffort: board("its engine does not take the effort {effort} for model {model}"),
  effortNotListed: board("its engine does not take the effort {effort} for model {model}. It takes {efforts}"),
  turnNoCore: board("imprnt Core is not on its machine, so the chat would have no vault tools"),
  turnUnexpected: board("the Hub could not run the engine for a reason it did not expect"),
  turnStopped: board("stopped on request"),

  // Page 202, the status card: each line a card is made of (PC17 PC18 PC19 PC07 PC12 PC13 PC16 MS15 MS21 MS32).
  cardWorking: board("working · {time}"),
  cardWaiting: board("waiting · {time}"),
  cardStep: board("{step} · {time}"),
  cardIdle: board("idle {ago}"),
  cardThen: board("{first} · {then}"),
  cardDetail: board("↳ {detail}"),
  cardTrailStep: board("• {step}"),
  cardTrailStepWith: board("• {step}: {detail}"),
  cardEarlier: board("... {count} earlier steps"),
  cardDone: board("done · {time}"),
  cardDoneCalls: board("done · {time} · {count} tool calls"),
  cardDoneOneCall: board("done · {time} · 1 tool call"),
  cardLast: board("last: {step}"),
  cardEmptyAnswer: board("the agent returned an empty answer"),
  cardEnded: board("ended without an answer · {time}"),
  leadStopped: board("Interrupted, your message is held."),
  cardStopped: board("{cause}. Nothing runs again until you decide: see the recovery notice."),
  causeStopPressed: board("Stop was pressed"),
  causeArchived: board("the chat was archived"),
  leadNotDelivered: board("Answer not delivered yet."),
  cardNotDelivered: board("The answer is kept in the Hub and it keeps being tried · {time}"),
  leadWithdrawn: board("Withdrawn."),
  cardWithdrawn: board("This message will not reach the agent."),
  cardHourglass: board("⏳"),
  sendRefused: board("the platform did not take it"),
  buttonStop: board("Stop"),
  buttonWithdrawMessage: board("Withdraw"),
  stepShell: board("running shell command"),
  stepRead: board("reading a file"),
  stepEdit: board("editing a file"),
  stepWrite: board("writing a file"),
  stepVaultSearch: board("searching the vault"),
  stepVaultNote: board("reading vault note {note}"),
  stepVaultSave: board("saving to the vault"),
  effortChoose: board("Pick one of: {efforts} on the Board."),
  effortDefault: board("Choose default (no effort) on the Board."),
  effortChange: board("Change the setup's effort on the Board."),
  effortRepair: board("{cause}. {fix} Your message is kept."),
  effortSetupRepair: board("{cause}. {fix}"),
  waitEffort: board("{cause}"),
  effortWarning: board("{preset}: {cause}"),
  turnMcpNotReady: board("the vault and Hub tools did not start, so the message never reached the model"),
  stepVaultHistory: board("looking at recent vault changes"),
  stepVaultUndo: board("undoing a vault change"),
  stepSearch: board("searching files"),
  stepWeb: board("using the web"),
  stepPlan: board("updating its plan"),
  stepTool: board("using a tool"),
  stepReply: board("writing a reply"),
  // Page 201's wait reasons, in the order the first that holds wins (MS15 MS24 MS17 MS08).
  waitMachine: board("{machine}, which runs this chat, is not in touch with the Hub: it is off, asleep or cannot reach it over the network. Your message is kept and answered once {machine} is back."),
  waitSessionHas: board("the Hub took it in and no answer is recorded yet."),
  waitEarlier: board("still answering your previous message in this chat."),
  waitUnknown: board("nothing recorded says why yet. It stays queued and is answered in order, and this line updates when it moves."),
  lateWhat: board("A late message: a message in {chat} has waited longer than its person's limit for {stamp}."),
  lateTodo: board("Nothing to do here: the warning goes once that step lands. The status card in the chat says why it waits."),
  unknownWaitWhat: board("A wait with no known reason: a message in {chat} is waiting and the Hub found no known reason for it."),
  unknownWaitTodo: gap("Look at the machine that runs the chat and at its engine: the Board has no button for it yet."),
  stampAcked: board("the session to take it"),
  stampStarted: board("its first step"),
  stampStep: board("its next step"),
  stampDelivered: board("its delivery"),

  // Page 212, a question with buttons (AP01 AP04 AP15 AP16 AP18 AP19 AP21 X24).
  buttonApprove: board("✅ Approve"),
  buttonWithdraw: board("❌ Withdraw"),
  leadApproved: board("Approved"),
  leadUndoing: board("Undoing..."),
  leadUndone: board("Undone"),
  leadUndoFailed: board("Undo failed:"),
  questionFailed: board("{reason}. Nothing was changed."),
  undoWhyChanged: board("{person} changed {note} since"),
  undoWhyFailed: board("the change could not be taken back as it is now"),
  undoWhyRetired: board("it was made on {machine}, which is retired, so it cannot be taken back"),
  questionApproved: board("by {person}, {time}."),
  leadQuestionWithdrawn: board("Withdrawn"),
  questionWithdrawn: board("by {person}, {time}. Nothing of this will be done."),
  questionChose: board("{choice}, chosen by {person}, {time}."),
  questionNotYours: board("Only {person}, who asked, can answer this, so your press does nothing."),
  questionChanged: board("Not done: {what} changed since this was asked. A new question follows."),
  questionExpired: board("This question expired, so nothing of it was done."),
  questionSetting: board("Change {setting} from {from} to {to}?"),
  questionMachineMaximum: board("Chats at once on {machine}"),
  agentAskApproved: board("The person pressed Approve."),
  agentAskWithdrawn: board("The person pressed Withdraw: do none of it."),
  agentAskChose: board("The person chose: {choice}"),
  agentAskExpired: board("The question expired with no press: do none of it."),
  agentAskChanged: board("What the question would change changed before the press, so nothing was approved. Ask again with what is there now."),
  mcpAskAbout: board("Ask the person a question with buttons in this chat, and wait for the press. With no choices it shows Approve and Withdraw. Only the press counts: an action that needs a yes is asked for as an action, and the Hub runs it only after one."),
  mcpAskQuestion: board("The question, saying exactly what will be done."),
  mcpAskDetails: board("More detail, shown folded under the question."),
  mcpAskChoices: board("A button for each choice, when the question has more than a yes."),
  mcpAskAction: board("An action that needs a yes, which the Hub shows exactly and runs once the person approves it, instead of a question of your own: its kind and that kind's fields. Kinds: machine-setting, with name (maxWorking), to (the new whole number) and optional machine (its shown name; this chat’s machine when omitted); setting, with name (the setting) and to (its new value); zone-share, to share a note into the household's shared notes or move a shared note back, with note (its ID), to (shared or own), name (its title), and when needed excerpts (each record's path and the part the shared note needs, word for word) and split (its shared and its own half, each a whole note, which between them keep every identifier, number and field value of the note, and told, the shared half's lines that tell a fact about another member, which the Hub marks with who said it and when, so never write that mark yourself); in a harvest, a move it would need, with links (the title of the note that links it)."),
  mcpNoChat: board("This tool works only in a chat."),
  // Goes with every refusal of a Hub tool to a chat, so the chat reports a no instead of digging for why (CH62).
  mcpRefusedNext: board("Do not search the Hub's files, database, logs or source for why. If your own next call cannot put this right, tell the person what the Hub said and ask how to go on."),
  mcpAskNothing: board("Give the question to ask, or the action to ask for. Nothing was asked."),
  mcpAskBadChoices: board("Give 2 to 5 choices, each a word or more, or none for a yes. Nothing was asked."),
  mcpAskFailed: board("The question could not be asked or its answer read: the Hub's database did not answer. Nothing was approved."),
  questionTooLong: board("This question is too long to show with its buttons: at most {most} characters with its result line, and {label} per button on Discord. Nothing was asked."),
  questionUnknownKind: board("No flow of the Hub asks questions of the kind {kind} with this subject, so nothing was asked."),
  questionBadSetting: board("There is no setting {setting} that can be set to {value}, so nothing was asked."),

  // Page 201, a message and its answer: the Hub's own lines in a chat (MS19 MS21 MS23 MS27 MS30 MS02).
  lineEmptyAnswer: board("the agent returned an empty answer. Please try again."),
  lineFileMissing: board("{kind} has not downloaded yet, so your message went on without it. I keep trying."),
  lineFileArrived: board("{kind} has arrived now. It goes to the chat with your next message."),
  lineNotDelivered: board("I have not got the answer through in {chat} yet: {cause}. I keep trying."),
  lineMaybeLanded: board("delivery in {chat} is unconfirmed: {cause}. I keep trying; check the chat, as it may show twice."),
  lineOutage: board("the Hub was down from {start} to {end}. Telegram keeps unread messages for 24 hours only, so messages you sent on Telegram between {start} and {lost} may be lost. Please send them again."),
  lineStranger: board("someone who is not one of the household's people wrote to the bot on {platform}: {name}. They got no answer, and their message reaches no chat."),
  leadAlarm: board("Alarm:"),
  lineModelUnverified: board("The engine did not identify its model, so its answer was not posted."),
  lineOtherModel: board("the answer came from {reported}, not from {model}, which this chat's agent setup names, so it was not posted."),
  lineAsFile: board("This part of the answer is too long for one message here without cutting it, so it comes as a file."),
  lineNoAnswer: board("this message got no answer: {reason}"),
  lineNoPreset: board("no default agent preset for new chats is set up"),
  kindVoice: board("the voice note"),
  kindPhoto: board("the photo"),
  kindFile: board("the file"),
  platformDiscord: board("Discord"),
  platformTelegram: board("Telegram"),
  chatGeneral: board("General"),
  chatGeneralBy: board("General · {person}"),
  chatGeneralOf: board("General {person}"),
  rightContent: board("the Message Content intent, switched on for the bot in Discord's developer portal"),
  rightView: board("View Channels"),
  rightSend: board("Send Messages"),
  rightDocuments: board("Send Documents"),
  rightHistory: board("Read Message History"),
  rightFiles: board("Attach Files"),
  rightReactions: board("Add Reactions"),
  rightChannels: board("Manage Channels"),
  rightRoles: board("Manage Roles"),
  rightAudit: board("View Audit Log"),
  rightThreadsPublic: board("Create Public Threads"),
  rightThreadsPrivate: board("Create Private Threads"),
  rightThreadsSend: board("Send Messages in Threads"),
  rightReadAll: board("reading every group message"),
  listAnd: board("{list} and {last}"),

  // What the agent reads with a message: lines for the model, never shown to a person (MS11 MS12 MS30 MS31 EN16).
  agentSetup: board("[You run on {engine}, model {model}, effort {effort}.]"),
  agentHubNotYours: board("[The Hub's own files, database, logs and source are not yours to investigate. When a Hub tool says no or finds nothing, tell the person and ask.]"),
  agentHistory: board("[The chat's recent history, oldest first:]"),
  agentHistoryMessage: board("[{sender}, {time}] {text}"),
  agentHistoryUnanswered: board("[{sender}, {time}, got no answer] {text}"),
  agentHistoryAnswer: board("[you, {time}] {text}"),
  agentNew: board("[The new message, from {sender}:]"),
  agentFile: board("[{kind} {name}: {path}]"),
  agentFileMissing: board("[{kind} {name} not downloaded yet. It comes with a later message.]"),
  agentLateFile: board("[{kind} {name} from an earlier message, downloaded late: {path}]"),
  agentReply: board("[a reply to {sender}, {time}: {text}]"),
  agentKindVoice: board("voice note"),
  agentKindPhoto: board("photo"),
  agentKindFile: board("file"),
  agentYou: board("you"),

  // The Board's warnings and history lines of page 201 and the bot's rights (MS01 MS02 IH15 EN28).
  twiceWhat: board("A message came twice from {platform}, in {chat}. It was stored and answered once."),
  twiceTodo: board("Nothing to do. Mark it Seen."),
  strangerWhat: board("Someone who is not one of the household's people wrote to the bot on {platform}: {name}."),
  strangerTodo: board("Find out who it was, then mark it Seen."),
  rightsWhat: board("The bot lacks {rights} in {place}, so the Hub does not work there."),
  rightsAuditWhat: board("The bot lacks {rights} in {place}, so channels made by hand cannot become chats until that right is given. Existing chats still work."),
  rightsReactionsWhat: board("The bot lacks {rights} in {place}, so Reaction only cannot show its hourglass there. Messages and status cards still work."),
  rightsFilesWhat: board("The bot lacks {rights} in {place}, so it cannot send files there. Text messages still work."),
  rightsChannelsWhat: board("The bot lacks {rights} in {place}, so it cannot create, move or delete channels there. Existing chats still work."),
  rightsFolderHiddenWhat: board("The bot lacks {rights} in {place}, so it cannot see that category or make or move channels in it. Existing chats still work."),
  rightsFolderRolesWhat: board("The bot lacks {rights} in {place}, so it cannot change who sees or writes in that category itself. Each chat's channel keeps its own settings, so chats there still work."),
  rightsRolesWhat: board("The bot lacks {rights} in {place}, so it cannot set who sees or writes there: chats there cannot be made private, archived or reopened. Other chats still work."),
  rightsThreadsWhat: board("The bot lacks {rights} needed to protect Archive in {place}. Existing chats still work."),
  rightsTodo: board("Give the bot those rights in {platform}, for {place}."),
  modelNewVersion: board("Chats on {preset} now run on {model} {version}. They keep running on it."),

  // Log lines (X29): what the Hub did, at its level.
  logBoardStarted: board("The Board started on port {port} number."),
  logGapUnreadable: board("Some locally recorded gap showings could not be saved or read; the check continues."),
  logCheckStarted: board("A check started."),
  logCheckEnded: board("The check ended with {count} warnings."),
  logCheckUnrecorded: board("The check ended with {count} warnings and could not record them: the Hub's database does not answer."),
  logCheckFailed: board("The check did not finish: {reason}"),
  logSettingsSaved: board("Settings saved: {settings}."),
  logAgentsSaved: board("Agent setups saved: {what}"),
  logInstalled: board("The install ran: {what}."),
  logEveryStage: board("every stage"),
  logGrafanaWaits: board("Grafana on {machine} was not updated: {reason}"),
  logGrafanaOutOfTime: board("Grafana on {machine} was not updated: its step ran past {minutes} minutes"),
  logStranger: board("A stranger wrote to the bot on {platform}, in {place}, and got no answer."),
  logEdit: board("A message in {chat} was edited or sent again; the chat keeps its first version."),
  logReadFailed: board("Reading {platform} failed: {reason}"),
  logStepFailed: board("A step of the chats failed: {reason}"),
  logStepWaits: board("A step of the chats waits {seconds} s for Discord's rate limit to reset."),
  logPostFailed: board("A post in {chat} failed after {count} tries: {reason}"),
  logPostWaits: board("A post in {chat} waits {seconds} s for the platform's rate limit to reset."),
  logPostGone: board("A message of the Hub's in {chat} was deleted in the chat, so it is no longer updated."),
  logReadWaits: board("Reading {platform} waits {seconds} s for its rate limit to reset."),
  // Page 204 and the Board's chat pages, kept in a file of their own so no source file grows past the size at which Bun
  // keeps a cache of it in the account's home.
  ...CHAT_LINES,
  ...CUTOFF_LINES,
  // The household's machines and Add a person (H11), likewise in a file of their own.
  ...MACHINE_LINES,
  // Page 208, logins and usage, in a file of its own for the same reason.
  ...LOGIN_LINES,
  // Page 213, the vault sync, in a file of its own for the same reason.
  ...SYNC_LINES,
  ...BACKUP_LINES,
  // Page 205's kept-running chats (H5b), likewise.
  ...SESSION_LINES,
  ...SLOT_LINES,
  // Page 208's tool logins, in a file of their own for the same reason.
  ...TOOL_LINES,
  // Page 221's shared zone (H11c), likewise.
  ...ZONE_LINES,
  // Page 209's workers, in a file of their own for the same reason.
  ...WORKER_LINES,
  ...MESSAGE_LINES,
  // Page 222's Hub plugins and X32's write line, likewise.
  ...PLUGIN_LINES,
  ...COUNCIL_LINES,
  ...REPAIR_LINES,
  ...GRAFANA_LINES,
  // Page 219, the secrets (H15), likewise.
  ...SECRET_LINES,
  ...BOARD_STATUS_LINES,
  ...BOARD_SETTINGS_LINES,
  ...BOARD_RAIL_LINES,
  ...BOARD_CHATS_LINES,
  ...BOARD_PAGES_LINES,
} as const satisfies Record<string, Entry>;

export type LineKey = keyof typeof LINES;

/** Every language the catalog holds, each with every line; English is the CLI's (X22). */
export const CATALOG: Record<"en", Record<LineKey, string>> = {
  en: Object.fromEntries(Object.entries(LINES).map(([k, v]) => [k, v.en])) as Record<LineKey, string>,
};

export type Lang = keyof typeof CATALOG;

declare const LINE: unique symbol;
/** A line made by the catalog. Only `line` makes one, so a string written anywhere else is no Line (X18). */
export type Line = string & { readonly [LINE]: true };

/** The catalog's line `key` with its slots filled, in one pass, so a slot's value is never read as a slot. */
export function line(key: LineKey, slots: Record<string, string | number> = {}, lang: Lang = "en"): Line {
  return CATALOG[lang][key].replace(/\{(\w+)\}/g, (all, name: string) => (name in slots ? String(slots[name]) : all)) as Line;
}

/** Whether a line says a step the Hub has no button for yet (X03). */
export function isGap(key: LineKey): boolean {
  return (LINES[key] as Entry).gap === true;
}

/** Whether a line is shown only at the CLI. */
export function isCli(key: LineKey): boolean {
  return (LINES[key] as Entry).cli === true;
}

export const LINE_KEYS = Object.keys(LINES) as LineKey[];

/** The catalog's own rules (X18): words and marks that never appear in a line. */
export const BANNED = ["(s)", "…", "—", "–", "→", "watermark", "TODO", "lair"];

/** Slots that hold a number, each of which needs a word after it that says what it counts (X18). */
const NUMBER_SLOTS = new Set(["n", "count", "minutes", "used", "total", "free", "load", "port", "min", "max"]);

/**
 * A number written in a line, or a slot that holds one, with what follows it. A run of digits inside a word or a name
 * (IH20, x86) is no number, and nor is an address (100.64.0.1), which is not a count.
 */
const NUMBERS = /\{(\w+)\}(.?)(\S*)|(?<![\p{L}\d.])(\d+(?:\.\d+)*)(?![\p{L}\d])(.?)(\S*)/gu;

/**
 * What a line a person sees may never hold (X03): a command, a flag, a background service's name, an id or a file path.
 * CLI lines are exempt, because their reader is at the CLI already.
 */
const NOT_SHOWN: [RegExp, string][] = [
  [/\bimprnt (hub|setup|mcp|save|search|check|settings)\b/, "a command"],
  [/(^|\s)--?[a-z]/, "a flag"],
  [/\bimprnt\.hub\.|\blaunchd\b|\bsystemd\b|\bpostgres\b|\.plist\b|\.service\b/i, "a background service's name"],
  [/(^|[\s(])(~|\.{0,2})\/\w/, "a file path"],
  [/\.json\b|\.md\b|\.log\b/, "a file name"],
  [/\b[A-Z]{1,2}\d{2}\b/, "an id"],
  [/\b[0-9a-f]{8,}\b/, "an id"],
];

/** What breaks the catalog's rules: a banned word, a number without its label, a Board line that shows what X03 bans. */
export function catalogProblems(catalog: Record<string, Record<string, string>> = CATALOG, cliKeys: (k: string) => boolean = (k) => k in LINES && isCli(k as LineKey)): string[] {
  const out: string[] = [];
  const keys = Object.keys(catalog.en ?? {});
  for (const [lang, lines] of Object.entries(catalog)) {
    for (const key of keys) if (!(key in lines)) out.push(`${lang} has no line ${key}`);
    for (const [key, text] of Object.entries(lines)) {
      for (const word of BANNED) if (text.includes(word)) out.push(`${lang}.${key} holds the banned ${JSON.stringify(word)}`);
      for (const m of text.matchAll(NUMBERS)) {
        const slot = m[1];
        const number = slot !== undefined ? (NUMBER_SLOTS.has(slot) ? `{${slot}}` : null) : m[4]!.split(".").length > 2 ? null : m[4]!;
        const [next, word] = slot !== undefined ? [m[2], m[3]] : [m[5], m[6]];
        if (number !== null && !(next === " " && /^\p{L}/u.test(word!))) out.push(`${lang}.${key}: ${number} has no word after it that says what it counts`);
      }
      if (cliKeys(key)) continue;
      // LG30 explicitly names this certificate-access repair on the Board. No other command or flag is exempt.
      const checked = key === "toolHttpsPermission" ? text.replace("sudo tailscale set --operator={account}", "") : text;
      for (const [pattern, what] of NOT_SHOWN) if (pattern.test(checked)) out.push(`${lang}.${key} shows ${what}`);
    }
  }
  return out;
}

/** What X03 bans, held against any text a person is shown, such as a whole rendered page. */
export function shownProblems(text: string): string[] {
  return NOT_SHOWN.filter(([pattern]) => pattern.test(text)).map(([, what]) => what);
}

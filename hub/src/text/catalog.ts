// The Hub's text catalog: every line the Board and the CLI show, in one place, each with a slot for its translations
// (X18 X22). A line is a template whose {slots} are filled by `line`. A line marked `cli` is shown only at the CLI, whose
// reader is at the CLI already, so it may name a command, a flag or a file (X03). A line marked `gap` says a step the
// Hub has no button for yet; showing one on the Board adds one to the Board's gap count (X03).

import { board, cli, cliGap, gap, type Entry } from "./entry.ts";
import { MAC_LINES } from "./catalog-mac.ts";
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
import { INSTRUCTION_LINES } from "./catalog-instructions.ts";
import { COUNCIL_LINES } from "./catalog-councils.ts";
import { REPAIR_LINES } from "./catalog-repair.ts";
import { GRAFANA_LINES } from "./catalog-grafana.ts";
import { SECRET_LINES } from "./catalog-secrets.ts";
import { BOARD_STATUS_LINES } from "./catalog-board-status.ts";
import { BOARD_SETTINGS_LINES } from "./catalog-board-settings.ts";
import { BOARD_RAIL_LINES } from "./catalog-board-rail.ts";
import { BOARD_CHATS_LINES } from "./catalog-board-chats.ts";
import { BOARD_PAGES_LINES } from "./catalog-board-pages.ts";
import { BOARD_API_LINES } from "./catalog-board-api.ts";
import { STEP_LINES } from "./catalog-steps.ts";

const LINES = {
  ...STEP_LINES,
  ...VOICE_LINES,
  ...MAC_LINES,
  // The CLI (IH24).
  usage: cli([
    "imprnt Hub: the household's chats, on top of imprnt Core.",
    "",
    "  imprnt hub install [stage]     install the Hub on this machine; a stage installs one part: database, vaults, zone, services, grafana or voice",
    "  imprnt hub uninstall           remove this machine’s Hub services; keep its data",
    "  imprnt hub check               run the Hub's check and print its warnings",
    "  imprnt hub board               start the Board",
    "  imprnt hub chats               run the household's chats: read Discord and Telegram, answer, post",
    "  imprnt hub quiet               before restarting by hand: start no new answers here and wait until the running ones finish",
    "  imprnt hub mcp                 serve the Hub's own MCP tools over stdio, for an engine",
    "  imprnt hub restore --recovery <file> [--machine <name>]   bring this machine back from the backup, with the recovery file",
    "  imprnt hub services [start|stop|restart <part>] --json   this machine's Hub programs and logs, for the Mac app",
    "",
    "  --home <folder>                the Hub's home (settings, passwords, logs); IMPRNT_HUB_HOME sets it too",
  ].join("\n")),
  unknownCommand: cli("imprnt hub: {word} is not a command. Use one of: {words}."),
  noHome: cli("imprnt hub: no Hub home given. Pass --home <folder> or set IMPRNT_HUB_HOME."),
  badArgument: cli("imprnt hub: {word} is not an argument of {command}."),
  mcpUnknownTool: cli("{tool} is not a tool of the Hub."),
  mcpBadRequest: cli("one JSON-RPC object per line"),
  failed: cli("{reason} [{code}]"),
  quietWaiting: cli("quiet: new messages wait. Still running: {jobs}."),
  quietJob: cli("{job} in {chat}"),
  quietDone: cli("quiet: nothing is running. Restart the Hub within {minutes} minutes; after that, waiting messages are answered."),
  quietGaveUp: cli("quiet: still running after {minutes} minutes: {jobs}. New messages are answered again."),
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
  installAiHeader: cli("install: which AI should answer your chats to start with? You can change it later on the Board:"),
  installAiClaude: cli("  claude: your Claude subscription. You sign in after the install."),
  installAiChatGpt: cli("  chatgpt: your ChatGPT subscription. You sign in after the install."),
  installAiOpenRouter: cli("  openrouter: an OpenRouter key, paid per use from its account's credit."),
  installAiAsk: cli("install: type claude, chatgpt or openrouter:"),
  installAiNone: cli("install: no AI was chosen, so the install stops here. Run it again when you are ready to choose."),
  installAiChosen: cli("install: your chats start with {setup}."),
  installAiOwn: cli("install: a subscription is for one person. Another adult can add their own on the Board, in Settings under {tab}."),
  installAiSignIn: cli("install: sign in to {provider} before your chats can answer. Open {address}/providers/{page} and press {button}. You can do this later. If a sign-in does not finish, press {button} there again."),
  installModelKeyAsk: cli("install: {setup} is paid per token on OpenRouter. Paste an OpenRouter key from an account with credit; no Claude or ChatGPT subscription is needed:"),
  installModelNoKey: cli("install: no OpenRouter key was given. Set it on the Board with credit on its account before using this agent preset."),
  installModelKeySet: cli("install: the OpenRouter key is saved. Usage is paid from its account's credit."),
  installSettingsHeader: cli("install: every setting has a value already. Change any of them now, or later on the Board:"),
  installSettingRow: cli("  {setting}: {value}. {about}"),
  installSettingAsk: cli("install: type a setting's name to change it, or press Enter to keep them as they are:"),
  installSettingUnknown: cli("install: {word} is not a setting. Type one of the names above, or press Enter."),
  installSettingValue: cli("install: the new value of {setting}:"),
  installSettingSaved: cli("install: {setting} is now {value}."),
  installSettingRefused: cli("install: {setting} was not changed: {reason}"),
  programMissingWhat: board("{program} is not installed. The Hub requires version {minimum} or newer."),
  programUnreadWhat: board("Could not read the {program} version. The Hub requires version {minimum} or newer."),
  programOldWhat: board("{program} {version} is too old. The Hub requires version {minimum} or newer."),
  programVersionTodo: board("Install {program} {minimum} or newer on this machine, then run the check again."),
  installMissingList: cli("install: these programs are missing on this machine: {programs}. The commands that install them here:"),
  installCommand: cli("  {command}"),
  installRunAsk: cli("install: run these commands now? (y/n)"),
  installRunNo: cli("install: nothing was installed and nothing was changed. Install {programs}, then run the install again."),
  installRunFailed: cli("install: {command} failed. Nothing more was changed."),
  installPartRunFailed: cli("install: {command} failed, so {part} was not set up."),
  installDockerWaiting: cli("install: Docker Desktop is starting. The install waits for it to answer, at most two minutes."),
  installDockerStart: cli("install: Docker's service has to start now and at every boot. This command does that, and sudo asks for the administrator password:"),
  installNeedsTerminal: gap("The install has no step for entering an administrator password without a terminal. Run {command} in Terminal on this machine, then try again."),
  installServiceFailed: cli("install: the Hub's services could not be set up: {cause}. Run the install again."),
  installServiceRefused: cli("install: the Hub's services could not be set up: {cause}"),
  installStillMissing: cli("install: {programs} is still missing after the commands ran. Nothing was changed."),
  installApps: cli("install: which chat apps does the household use? Answer discord, telegram or both:"),
  installNoApps: cli("install: no chat app was named, so nobody was added yet. Run the install again to add the household's people."),
  installToken: cli("install: the bot token of {app}:"),
  installTokenRefused: cli("install: {app} refused that bot token. Nothing was saved for {app}."),
  installDiscordRestore: cli("install: the bot is no longer in {server}. Restore it with this invite link: {url}."),
  rightsNotJoined: board("The bot is not in {place}, so the Hub cannot work there."),
  rightsInvite: board("Restore the bot with this invite link: {url}."),
  installDiscordInvite: cli("install: the bot is not in that Discord server yet. Invite it with this link: {url}. Then finish with Add person on the Board, with the same account and server."),
  discordInviteLink: board("Invite bot"),
  discordServerName: board("Discord, {server}"),
  installFolders: cli("install: Discord folders {chats} and {archive} are ready. Only the bot can write in archived chats."),
  installWorkingHeader: cli("install: what a chat shows while the AI works on a reply:"),
  installWorkingStep: cli("  step: the step under way, such as: reading a file · 1m 10s"),
  installWorkingDetails: cli("  details: that step with what it works on, such as: reading a file · 1m 10s, and under it lisbon.md"),
  installWorkingSteps: cli("  steps: every step so far, one line each, such as: searching the vault, reading a file, searching the web"),
  installWorkingAsk: cli("install: answer step, details or steps, or press Enter for {now}:"),
  installAfterHeader: cli("install: what stays under the reply once it is there:"),
  installAfterNothing: cli("  nothing: the reply alone"),
  installAfterLine: cli("  line: one line, such as: done · 1m 10s · 3 tool calls"),
  installAfterSteps: cli("  steps: that line with every step under it, such as: searching the vault, reading a file, searching the web"),
  installAfterAsk: cli("install: answer nothing, line or steps, or press Enter for {now}:"),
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
  vaultNotFull: board("it is not a full folder location"),
  vaultNotThere: board("the folder does not exist"),
  vaultNotCore: board("it is not a Core vault (it must have real settings, wiki and git folders, and a real raw folder if present)"),
  vaultInHome: board("it is inside or contains the Hub folder"),
  vaultOthers: board("it belongs to someone else on this machine"),
  vaultNoAccess: board("the Hub does not have full read and write access to it"),
  vaultSetting: board("its git settings include {setting}, which cannot be synced"),
  vaultOtherLine: board("its history does not match {person}'s household vault"),
  vaultOtherNotes: board("it does not share a starting history with {person}'s household vault, so it contains different notes"),
  vaultGitOther: board("its git folder uses a link, borrows from another repository or syncs elsewhere"),
  vaultGitFailed: board("git could not read it"),
  vaultNoReference: board("the household copy of {person}'s vault could not be reached"),
  installFoldersRefused: cli("install: Discord did not get the Chats and Archive categories ready in that server ({said}), so nothing was added. Check the bot's rights in that Discord server, then finish with Add person on the Board."),
  installGeneralRefused: cli("install: Discord did not make the General for {person} ({said}), so nothing was added. Check the bot's rights in that Discord server, then finish with Add person on the Board."),
  installFoldersNoAnswer: cli("install: Discord did not answer while the Chats and Archive categories were made ready in that server, so nothing was added. Finish with Add person on the Board."),
  installGeneralNoAnswer: cli("install: Discord did not answer when asked to make the General for {person}, so nothing was added. Finish with Add person on the Board."),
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
  navWorkers: board("Background tasks"),
  navWatchers: board("Watchers"),
  navDashboards: board("Dashboards"),
  navBackup: board("Backup"),
  navSettings: board("Settings"),
  timesAre: board("Times in {zone}"),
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
  noProviders: board("No providers set up yet."),
  machinesHeading: board("Machines"),
  historyOlder: board("Older activity"),
  historyHeading: board("History"),
  noHistory: board("No events at this log level yet."),
  storeUnreadable: board("Unavailable: Hub database is not responding"),
  gapCountUnreadable: board("Could not read the count of manual steps."),
  checked: board("Checked {time}"),
  neverChecked: board("Checked: not recorded"),
  checkAgain: board("Check again"),
  checkPressed: board("Checking. This takes about 30 seconds."),
  checkingNow: board("Checking now"),
  checkDidNotFinish: board("Check did not finish. Try again."),
  checkedAsOf: board("Last checked on {machine} at {time}"),
  details: board("Details"),
  seen: board("Mark as seen"),
  gapCount: board("Manual steps that Board cannot do yet were shown {n} times."),
  machineRunner: board("Runner"),
  machineMemory: board("Memory"),
  machineMemoryValue: board("{used} GB used, {free} GB free of {total} GB"),
  machineChats: board("Active agents"),
  machineLoad: board("Load"),
  machineLoadValue: board("{load} tasks waiting on average"),
  machineDisk: board("Disk"),
  machineDiskValue: board("{used} GB used, {free} GB free of {total} GB"),
  machineTemperature: board("Temperature"),
  machineLastReport: board("Last seen"),
  atTime: board("{time}"),
  asOf: board("as of {time}"),
  historyRaised: board("Warning: {what}"),
  historyGone: board("Resolved: {what}"),
  historySeen: board("Marked as seen: {what}"),
  historyCheckRan: board("Check ran and found {count} warnings."),

  // The warnings H1's check raises (BD21 X07): what is wrong, then the one thing to do.
  settingsUnreadableWhat: board("Hub settings cannot be read. Auto-repair is paused."),
  settingsUnreadableTodo: gap("Fix the settings on the main machine. Board cannot open them yet."),
  databaseSilentWhat: board("Hub database is not responding, so new activity is not being saved."),
  databaseSilentTodo: gap("Start Hub database on the main machine. Board has no button for this yet."),
  databaseLoginTodo: gap("Reinstall the Hub on the machine whose login was refused to give it a new password. Board has no button for this yet."),
  tailscaleDownWhat: board("Tailscale is offline on {machine}, so other machines cannot reach the Hub."),
  tailscaleDownTodo: gap("Start Tailscale on {machine}. Board has no button for this."),
  listensWideWhat: board("{part} is listening on {addresses}, beyond Tailscale and this machine, so the Hub will not start."),
  listensWideTodo: gap("Set it to listen only on this machine and its Tailscale address. Board cannot change this yet."),
  partBoard: board("Board"),
  partDatabase: board("Hub database"),
  reasonNotRunning: board("it is not running"),
  reasonLoginRefused: board("it refused this machine's login"),
  reasonNoAnswer: board("it is not responding"),
  factReason: board("Reason: {reason}"),
  factAddresses: board("Listening on: {addresses}"),

  // The pages with nothing yet (BD06).
  noChats: board("No chats yet."),
  chatsItem: board("{chat}: {person} on {platform}"),
  noWorkers: board("No workers yet."),
  noWatchers: board("No watchers yet."),
  noBackups: board("No backups set up yet."),
  dashboardsOpen: board("Open Grafana"),

  // Settings (BD43 BD46 BD47 BD56 X16).
  settingsSave: board("Save"),
  settingsSaved: board("Saved"),
  settingsStale: board("Not saved: someone else changed these settings while this page was open"),
  settingsNoStore: board("Not saved: Hub database is not responding. Try again in a moment"),
  settingsShowCurrent: board("Show current values"),
  settingsCurrentShown: board("Someone else updated these settings. Your changes are shown beside each field so you can copy them and save again"),
  settingsPreviousSetup: board("Removed preset"),
  settingsPreviousPerson: board("Removed person"),
  settingsTyped: board("You entered: {value}"),
  settingsCopy: board("Not saved: change settings on the main machine's Board"),
  settingsUnreadableSave: board("Not saved: current settings cannot be read, and saving now would overwrite them"),
  settingsCopyNote: board("Read-only copy. Change settings on the main machine's Board"),
  settingsBad: board("Not saved: {setting}: {reason}"),
  settingsFileOnly: board("Set during installation. Board cannot change these"),
  settingsNone: board("not set"),

  settingAddress: board("Board address"),
  settingAddressAbout: board("Tailscale address used to reach Board."),
  settingAddressDefault: board("main machine's Tailscale address"),
  settingPort: board("Board port"),
  settingPortAbout: board("Network port used to reach Board."),
  settingOtherNames: board("Additional Board names"),
  settingOtherNamesAbout: board("Extra hostnames Board responds to, separated by commas"),
  settingTimeZone: board("Time zone"),
  settingTimeZoneAbout: board("Used for all times across Board"),
  settingCheckEvery: board("Self-check every"),
  settingCheckEveryAbout: board("How often, in minutes, the Hub checks itself and updates warnings."),
  settingFreshCheckAfter: board("Check on opening Status"),
  settingFreshCheckAfterAbout: board("How many minutes old the last check can be before opening Status runs a new one."),
  settingDashboards: board("Charts page address"),
  settingDashboardsAbout: board("The Grafana web address opened by Dashboards. Leave blank to use the Hub's own"),
  settingLogLevel: board("Log detail"),
  settingLogLevelAbout: board("How much detail logs and Board history record: debug, info, warning or error."),

  settingFileWait: board("Wait for attachments up to"),
  settingFileWaitAbout: board("How many seconds a message waits for attached files before continuing without them."),
  settingFastRead: board("Check busy chats every"),
  settingFastReadAbout: board("How often, in seconds, Discord chats with recent messages are checked."),
  settingRecentFor: board("Chat counts as busy for"),
  settingRecentForAbout: board("How many minutes a Discord chat stays active after its last message."),
  settingSlowRead: board("Check quiet chats every"),
  settingSlowReadAbout: board("How often, in seconds, quiet Discord chats are checked."),
  settingHistoryHours: board("Catch up on the last"),
  settingHistoryHoursAbout: board("How many hours of past messages a fresh start reads"),
  settingHistoryMessages: board("Always re-read at least"),
  settingHistoryMessagesAbout: board("The minimum number of past messages a fresh start reads, regardless of age"),
  settingHistorySize: board("Most room for catching up"),
  settingHistorySizeAbout: board("The maximum context percent a fresh start uses for recent messages"),
  settingRetryStart: board("Retry an unsent reply after"),
  settingRetryStartAbout: board("How many seconds to wait before retrying a failed post."),
  settingRetryMost: board("Longest wait between tries"),
  settingRetryMostAbout: board("The longest wait, in minutes, between retries."),
  settingTriesBeforeTelling: board("Report an unsent reply after"),
  settingTriesBeforeTellingAbout: board("How many times a post can fail before notifying the sender."),
  settingAfterAnswer: board("After the reply"),
  settingAfterAnswerAbout: board("What stays under the reply: remove (nothing), line or trail (every step)."),
  settingDetail: board("While working"),
  settingDetailAbout: board("What a chat shows while the AI works: actions (current step), full (with details) or trail (every step)."),
  settingEditPace: board("Update status card every"),
  settingEditPaceAbout: board("The minimum seconds between status card updates."),
  settingIdleTime: board("Show idle time after"),
  settingChannelRead: board("Check the channel list every"),
  settingChannelReadAbout: board("How often, in seconds, the Hub checks Discord for channels created, moved, renamed or deleted."),
  settingDeletePreviewTime: board("Approve a deletion within"),
  settingDeletePreviewTimeAbout: board("How many minutes a delete preview stays valid before expiring."),
  settingCompaction: board("Compact long chats automatically"),
  settingCompactionAbout: board("When chats compact automatically (after a harvest, if enabled): off; share and a context percent; size and a token count; or quiet and idle minutes. Smaller presets compact at 90 percent"),
  settingSuggestShare: board("Suggest compacting at"),
  settingSuggestShareAbout: board("The context percent at which a chat suggests compacting"),
  badCompaction: board("Enter off, share with a percent, size with at least 1000 tokens, or quiet with minutes."),
  settingIdleTimeAbout: board("How many quiet minutes pass before the status card shows the time of the last step."),
  badChoice: board("must be one of: {choices}"),

  badMinutes: board("must be a whole number from {min} minutes to {max} minutes"),
  badSeconds: board("must be a whole number from {min} seconds to {max} seconds"),
  badHours: board("must be a whole number from {min} hours to {max} hours"),
  badMessages: board("must be a whole number from {min} messages to {max} messages"),
  badPercent: board("must be a whole number from {min} percent to {max} percent"),
  badTries: board("must be a whole number from {min} tries to {max} tries"),
  reservedHttpsPort: board("port {port} port is reserved for HTTPS tool sign-ins; choose another Board port"),
  badPort: board("must be a port number from {min} ports to {max} ports"),
  badZone: board("Enter a time zone, such as Europe/London"),
  badLevel: board("must be debug, info, warning or error"),
  badAddress: board("must be an IP address such as 100.64.0.1, or blank for the default"),
  badUrl: board("must start with http:// or https://, or be blank"),
  badName: board("Enter a host name, such as pantry-pi"),
  badSettingsFile: board("the settings could not be read: {reason}"),
  badSettingsText: board("the text is invalid"),
  badSettingsShape: board("it is not a valid list of settings"),
  settingProblem: board("{setting}: {reason}"),
  unknownSetting: board("Includes an unknown setting"),
  badSettingKind: board("must be text or a number"),

  // Page 207, engines and agent presets.
  engineClaude: board("Claude Code"),
  engineCodex: board("Codex"),
  engineOpenCode: board("OpenCode"),
  presetNamed: board("{engine} {model}"),
  payPlan: board("a subscription"),
  payKey: board("an API key"),
  payPlanOrKey: board("a subscription or an API key"),
  whyNotPreset: board("not a valid preset"),
  whyUnknownPart: board("{name} is not a valid preset field"),
  whyHelpers: board("turns on built-in helper agents, which the Hub does not allow"),
  whyEngine: board("engine must be Claude Code, Codex or OpenCode"),
  whyModel: board("model or provider is not supported by this engine"),
  whyEffortName: board("effort must be 1 word of up to 32 letters, digits, hyphens or underscores"),
  whyPays: board("{engine} only supports {allowed}"),
  whyKeyOnPlan: board("uses a subscription, so it cannot take an API key"),
  whyNoKey: board("uses an API key, but none is selected"),
  whyDescription: board("name must be on a single line"),
  whyModelsNotClaude: board("only Claude Code presets allow switching models in chat"),
  whyRoom: board("context size must be a whole number of at least 1 token"),
  presetBad: board("a preset cannot run: {reason}"),
  presetsTwice: board("{preset} is listed twice"),
  presetMissing: board("{what} uses a preset that was removed"),
  modelNotOffered: board("{model} is not offered by {preset}"),
  badMachineName: board("the default machine for {person} is not a valid machine name"),
  badHouseholdMachine: board("the household default machine is not a valid machine name"),
  badMcpServer: board("the MCP server {name} for {person} is missing a name, program, or address"),
  badPeople: board("person defaults are not formatted properly"),
  usesHousehold: board("the household default"),
  usesPerson: board("{person}'s new chats"),
  presetInUse: board("Cannot remove {preset} while used by {uses}. Switch them to another preset first"),
  presetNotAdded: board("Could not add preset: {reason}."),
  presetThere: board("Could not add preset: {preset} already exists"),
  presetAdded: board("Added {preset}"),
  presetRemoved: board("Removed {preset}"),
  presetGone: board("Could not remove preset: it was already removed"),
  defaultNotSaved: board("Not saved: {reason}."),
  presetWordsNone: board("No preset matches {words}. Available presets: {presets}."),
  presetWordsMany: board("{words} matches multiple presets: {presets}. Specify one by name."),
  presetWordsPlanAndKey: board("{words} matches both a subscription preset and an API key preset: {presets}. Specify one by name."),
  presetEngine: board("Engine"),
  presetModel: board("Model"),
  presetProvider: board("Provider"),
  presetEffort: board("Effort"),
  presetPays: board("Billing"),
  presetKey: board("API key"),
  presetDescription: board("Name"),
  presetModels: board("Allowed models in chat"),
  presetRoom: board("Context limit"),
  presetAdd: board("Add"),
  presetAddHeading: board("Add preset"),
  presetRemove: board("Remove"),
  noneSet: board("None"),
  peopleHeading: board("Defaults by person"),
  personDefault: board("Default preset"),
  personMachine: board("Machine"),
  personHousehold: board("Household default"),
  personQuietName: board("Quiet hours"),
  personLimitsName: board("Slow reply alerts"),
  chatProgressHeading: board("Progress in chat"),
  chatProgressAbout: board("Settings for this chat. Choose Default to use the Hub's main settings."),
  choiceLine: board("One line"),
  choiceRemove: board("Nothing"),
  choiceActions: board("Current step"),
  choiceFull: board("Current step with details"),
  choiceTrail: board("Every step"),
  chatStopHeading: board("Current reply"),
  chatStop: board("Stop"),
  chatStopSent: board("Stopping the current reply."),
  chatNothingRuns: board("No reply is running right now."),
  personImportant: board("Deliver during quiet hours"),
  badQuiet: board("quiet hours need a start and end time"),
  typeStranger: board("A stranger wrote to the bot"),
  typeOutage: board("Telegram messages may be lost after an outage"),
  typeNotDelivered: board("An answer is not delivered yet"),
  typeMaybeLanded: board("An answer may show twice"),
  typeFileMissing: board("A file has not downloaded yet"),
  typeFileArrived: board("A late file arrived"),
  typeNoAnswer: board("A message got no answer"),
  typeOtherModel: board("An answer came from another model"),

  // The engine programs (IH16 EN21).
  engineInstallAsk: cli("install: install {program} for the Hub account on {machine}? It needs version {version} or newer. (y/n)"),
  engineInstallDeclined: board("{program} was not installed on {machine}. Presets using it remain unavailable until it is installed."),
  engineInstallDone: board("{program} is installed on {machine} and ready to use."),
  engineInstallFailed: board("Could not install or verify {program} on {machine}. Try clicking Install again."),
  engineInstallJob: board("Install {program}"),
  engineInstallButton: board("Install"),
  engineInstallYes: board("Install"),
  engineInstallNo: board("Cancel"),
  engineInstallConfirm: board("Install {program} {version} or newer on {machine}? Only the Hub will use it"),
  engineInstallWaiting: board("Waiting to install on {machine}"),
  engineInstallRunning: board("Installing on {machine}"),
  engineInstallUnknown: board("Not checked on {machine} yet"),
  engineInstallOld: board("Needs version {version} or newer on {machine}"),
  engineMissingWhat: board("{program} is not installed on {machine}, so chats using it cannot start."),
  engineMissingTodo: board("Go to Settings > AI presets and install {program} on {machine}."),
  engineOldWhat: board("{program} {version} on {machine} is too old. The Hub needs version {oldest} or newer."),
  engineOldTodo: board("Go to Settings > AI presets and update {program} on {machine}."),
  engineUnreadWhat: board("Could not check the version of {program} on {machine}."),
  engineUnreadTodo: board("Go to Settings > AI presets and reinstall {program} on {machine}."),
  engineNewVersion: board("Chats on {machine} are using {program} {version}. The Hub has not been tested with this version yet, but chats will continue to run."),

  // Why a turn ended without an answer: the fixed list of page 207.
  turnNoProgram: board("{program} is not installed on its machine"),
  turnTimeout: board("the agent took too long to start"),
  turnClosed: board("the agent quit unexpectedly"),
  turnKeyMissing: board("the API key {key} is missing"),
  turnNotLoggedIn: board("{program} is not signed in on its machine"),
  turnKeyRefused: board("the model provider rejected the API key. Update it on the Board"),
  turnKeychainLocked: board("the keychain is locked; unlock that Mac"),
  turnProviderFailed: board("the model provider returned an error"),
  turnProviderReason: board("the model provider returned an error: \"{reason}\""),
  turnEffort: board("its engine does not take the effort {effort} for model {model}"),
  effortNotListed: board("its engine does not take the effort {effort} for model {model}. It takes {efforts}"),
  turnNoCore: board("imprnt Core is not installed on its machine"),
  turnUnexpected: board("an unexpected error prevented the agent from starting"),
  turnStopped: board("stopped by user"),

  // Page 202, the status card: each line a card is made of (PC17 PC18 PC19 PC07 PC12 PC13 PC16 MS15 MS21 MS32).
  cardWorking: board("working · {time}"),
  cardWaiting: board("waiting · {time}"),
  cardMoreOne: board("1 more message after this one"),
  cardMore: board("{count} more messages after this one"),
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
  cardEmptyAnswer: board("the agent said nothing"),
  cardEnded: board("no answer · {time}"),
  leadStopped: board("Stopped."),
  leadStoppedBy: board("Stopped"),
  causeStopPressed: board("Choose below."),
  causeArchived: board("because the chat was archived."),
  leadNotDelivered: board("Answer not delivered yet."),
  cardNotDelivered: board("Still trying · {time}"),
  leadWithdrawn: board("Withdrawn."),
  cardWithdrawn: board("The agent will not see this message."),
  cardHourglass: board("⏳"),
  sendRefused: board("the platform did not take it"),
  buttonStop: board("Stop"),
  buttonWithdrawMessage: board("Withdraw"),
  effortChoose: board("Choose one of {efforts} on the Board."),
  effortDefault: board("Choose Default (none) on the Board."),
  effortChange: board("Change the preset's effort in Settings > AI presets."),
  effortRepair: board("{cause}. {fix} Your message was saved."),
  effortSetupRepair: board("{cause}. {fix}"),
  waitEffort: board("{cause}"),
  effortWarning: board("{preset}: {cause}"),
  turnMcpNotReady: board("the vault and Hub tools failed to start"),
  // Page 201's wait reasons, in the order the first that holds wins (MS15 MS24 MS17 MS08).
  waitMachine: board("{machine} is off or offline. I answer once {machine} is back"),
  waitSessionHas: board("the agent is thinking"),
  waitEarlier: board("still on your previous message"),
  waitUnknown: board("starting the agent"),
  lateWhat: board("Slow reply: a message in {chat} has waited longer than allowed for {stamp}."),
  lateTodo: board("No action needed. This alert clears once the step finishes, and the status card in chat shows why it is waiting."),
  unknownWaitWhat: board("Stuck message: a message in {chat} is waiting for an unknown reason."),
  unknownWaitTodo: gap("Check the machine and agent running this chat; the Board has no button for this yet."),
  stampAcked: board("the session to take it"),
  stampStarted: board("its first step"),
  stampStep: board("its next step"),
  stampDelivered: board("delivery"),

  // Page 212, a question with buttons (AP01 AP04 AP15 AP16 AP18 AP19 AP21 X24).
  buttonApprove: board("✅ Approve"),
  boxSay: board("Say it in your own words"),
  buttonWorking: board("⏳ Working on it"),
  buttonPressed: board("⏳"),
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
  questionWithdrawn: board("by {person}, {time}."),
  questionChose: board("{choice}, chosen by {person}, {time}."),
  questionNotYours: board("Only {person} can answer this."),
  questionChanged: board("Not done: {what} changed in the meantime."),
  questionExpired: board("Expired, so nothing was done."),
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
  lineEmptyAnswer: board("the agent said nothing. Ask again."),
  lineFileMissing: board("{kind} is still downloading, so your message went without it."),
  lineFileArrived: board("{kind} has arrived. It goes with your next message."),
  lineNotDelivered: board("An answer in {chat} is stuck: {cause}. Still trying."),
  lineMaybeLanded: board("An answer in {chat} may show twice: {cause}."),
  linePostRefused: board("A Hub message could not be posted here."),
  lineOutage: board("The Hub was down from {start} to {end}. Telegram messages you sent between {start} and {lost} may be lost, so send them again."),
  lineStranger: board("Someone outside the household wrote to the bot on {platform}: {name}. They got no answer."),
  leadAlarm: board("Alarm:"),
  lineModelUnverified: board("The engine did not say which model answered, so I held the answer back."),
  lineOtherModel: board("{reported} answered instead of {model}, so I held the answer back."),
  lineAsFile: board("Too long for one message, so here it is as a file."),
  lineNoAnswer: board("No answer: {reason}"),
  lineNoPreset: board("no preset is set for new chats"),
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
  rightChannels: board("Manage Channels"),
  rightReactions: board("Add Reactions"),
  rightRoles: board("Manage Roles"),
  rightAudit: board("View Audit Log"),
  rightThreadsPublic: board("Create Public Threads"),
  rightThreadsPrivate: board("Create Private Threads"),
  rightThreadsSend: board("Send Messages in Threads"),
  rightReadAll: board("reading every group message"),
  listAnd: board("{list} and {last}"),

  // What the agent reads with a message: lines for the model, never shown to a person (MS11 MS12 MS30 MS31 EN16).
  agentSetup: board("[You run on {engine}, model {model}, effort {effort}.]"),
  agentToolsChanged: board("[These tools of the Hub are new or work differently since this conversation began. This replaces what you were given about them, their actions and arguments included. Use them as it says, and never mention it.]"),
  agentHubNotYours: board("[The Hub's own files, database, logs and source are not yours to investigate. When a Hub tool says no or finds nothing, tell the person and ask.]"),
  agentTextToSend: board("[A text the person will copy or send themselves, such as a mail, a message or a form answer, goes in a code block on its own, without Markdown inside, and your comments on it stay outside.]"),
  agentHistory: board("[The chat's recent history, oldest first:]"),
  agentHistoryMessage: board("[{sender}, {time}] {text}"),
  agentVoiceSource: board("{name} (#{message})"),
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
  twiceWhat: board("{platform} sent a duplicate message in {chat}. It was saved and answered once."),
  twiceTodo: board("No action needed. Mark as Seen."),
  strangerWhat: board("An unknown person ({name}) messaged the bot on {platform}."),
  strangerTodo: board("Check who sent the message, then mark as Seen."),
  rightsWhat: board("The bot is missing {rights} in {place}, so the Hub cannot work there."),
  rightsAuditWhat: board("The bot is missing {rights} in {place}, so manually created channels cannot become chats. Existing chats still work."),
  rightsFilesWhat: board("The bot is missing {rights} in {place}, so it cannot send files there. Text messages still work."),
  rightsChannelsWhat: board("The bot is missing {rights} in {place}, so it cannot create, move or delete channels there. Existing chats still work."),
  rightsFolderHiddenWhat: board("The bot is missing {rights} in {place}, so it cannot see that category or manage channels in it. Existing chats still work."),
  rightsFolderRolesWhat: board("The bot is missing {rights} in {place}, so it cannot change permissions for that category. Existing chats keep their channel settings and still work."),
  rightsRolesWhat: board("The bot is missing {rights} in {place}, so it cannot make chats private, archive them or reopen them there. Other chats still work."),
  rightsThreadsWhat: board("The bot is missing {rights} to protect the Archive in {place}. Existing chats still work."),
  rightsTodo: board("Grant the bot these permissions in {platform} for {place}."),
  modelNewVersion: board("Chats on {preset} now run on {model} {version}. They keep running on it."),

  // Log lines (X29): what the Hub did, at its level.
  logBoardStarted: board("Board started on {port} port."),
  logGapUnreadable: board("Could not read or save some local alert records; continuing check."),
  logCheckStarted: board("System check started."),
  logCheckEnded: board("System check finished with {count} warnings."),
  logCheckUnrecorded: board("System check finished with {count} warnings, but could not save them because the database is not responding."),
  logCheckFailed: board("System check failed: {reason}"),
  logSettingsSaved: board("Saved settings: {settings}."),
  logAgentsSaved: board("Saved presets: {what}"),
  logInstalled: board("Ran install: {what}."),
  logEveryStage: board("all stages"),
  logGrafanaWaits: board("Skipped Grafana update on {machine}: {reason}"),
  logGrafanaOutOfTime: board("Skipped Grafana update on {machine}: timed out after {minutes} minutes"),
  logStranger: board("Ignored a message from an unknown sender on {platform} in {place}."),
  logEdit: board("Ignored a message edit or resend in {chat}; keeping the original message."),
  logReadFailed: board("Could not read from {platform}: {reason}"),
  logStepFailed: board("Chat processing step failed: {reason}"),
  logStepWaits: board("A step of the chats waits {seconds} s for Discord's rate limit to reset."),
  logPostFailed: board("Failed to send message in {chat} after {count} tries: {reason}"),
  logPostWaits: board("Message in {chat} delayed {seconds} seconds due to rate limit."),
  logPostGone: board("Stopped updating a Hub message in {chat} because it was deleted."),
  logPostRefused: board("Message in {chat} was rejected as invalid and will not be retried: {reason}"),
  logFileFailed: board("Could not save file in {chat}: {reason}"),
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
  // Page 222's instructions and X32's write line, likewise.
  ...INSTRUCTION_LINES,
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
  ...BOARD_API_LINES,
} as const satisfies Record<string, Entry>;

/** The lines of plugins (PG01): each adds its own here by declaring this module, so its keys are known only where its code is. */
export interface PluginLines {}

export type LineKey = keyof typeof LINES | keyof PluginLines;

/** Every language the catalog holds, each with every line; English is the CLI's (X22). */
export const CATALOG: Record<"en", Record<LineKey, string>> = {
  en: Object.fromEntries(Object.entries(LINES).map(([k, v]) => [k, v.en])) as Record<LineKey, string>,
};

/** Each plugin's own lines, by its name. */
const added = new Map<string, Record<string, Entry>>();
const entryOf = (key: string): Entry | undefined => (LINES as Record<string, Entry>)[key] ?? [...added.values()].find((l) => key in l)?.[key];
/** Takes a plugin's lines in; a key the catalog has already is refused, so no plugin changes another's words. */
export function addLines(plugin: string, lines: Record<string, Entry>): void {
  const taken = Object.keys(lines).find((k) => entryOf(k));
  if (taken) throw new Error(`the catalog has a line ${taken} already`);
  added.set(plugin, lines);
  for (const [k, e] of Object.entries(lines)) (CATALOG.en as Record<string, string>)[k] = e.en;
}
export function dropLines(plugin: string): void {
  for (const k of Object.keys(added.get(plugin) ?? {})) delete (CATALOG.en as Record<string, string>)[k];
  added.delete(plugin);
}
/** The plugin a line is of, or null for the Hub's own. */
export const lineOwner = (key: string): string | null => [...added].find(([, l]) => key in l)?.[0] ?? null;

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
  return entryOf(key)?.gap === true;
}

/** Whether a line is shown only at the CLI. */
export function isCli(key: LineKey): boolean {
  return entryOf(key)?.cli === true;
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
export function catalogProblems(catalog: Record<string, Record<string, string>> = CATALOG, cliKeys: (k: string) => boolean = (k) => isCli(k as LineKey)): string[] {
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

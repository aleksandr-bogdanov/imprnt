import { board } from "./entry.ts";

// The catalog's lines of the Board's Settings page, as the redesign draws them: part of the one text catalog, which spreads
// them into its own (X18).

export const BOARD_SETTINGS_LINES = {
  // The page's groups, as its index and its sections name them.
  settingsGroupChats: board("Chats"),
  settingsGroupVoice: board("Voice and photos"),
  settingsGroupReading: board("Reading messages"),
  settingsGroupCutOff: board("Incomplete replies"),
  settingsGroupWorkers: board("Workers and councils"),
  settingsGroupBetweenChats: board("Messages between chats"),
  settingsGroupSync: board("Vault sync"),
  settingsGroupMachines: board("Machines"),
  settingsGroupOther: board("Other"),
  settingsGroupPeople: board("People"),
  settingsSavedNamed: board("Saved: {settings}"),
  settingsSavedNothing: board("No changes to save"),
  settingsSectionMachines: board("Machines"),

  // Units shown beside a number.
  unitSeconds: board("seconds"),
  unitMinutes: board("minutes"),
  unitHours: board("hours"),
  unitDays: board("days"),
  unitYears: board("years"),
  unitPercent: board("percent"),
  unitTokens: board("tokens"),
  unitMegabytes: board("MB"),
  unitGigabytes: board("GB"),
  unitCharacters: board("characters"),
  unitTries: board("attempts"),
  unitMessages: board("messages"),
  unitSeats: board("seats"),
  unitCopies: board("backups"),

  // The names of closed choices.
  switchOn: board("On"),
  switchOff: board("Off"),
  levelDebug: board("Everything"),
  levelInfo: board("Normal"),
  levelWarning: board("Warnings and errors"),
  levelError: board("Errors only"),
  recognizerNone: board("Off"),
  recognizerParakeet: board("Parakeet (on main machine)"),
  recognizerDeepgram: board("Deepgram (paid per use)"),
  keptPerMessage: board("Stop after each reply"),
  keptKept: board("Stay active"),

  // Agent presets and people.
  personMachineMain: board("Main machine"),
  personQuietNone: board("No quiet hours"),
  personLimitsAbout: board("How long to wait before a chat's status card explains why a reply is late"),
  personLimitAck: board("Message not received"),
  personLimitStart: board("Work not started"),
  personLimitStep: board("No progress"),
  personLimitDelivery: board("Reply not delivered"),
  personLimitTranscribe: board("Voice message not transcribed"),
  councilsNamesHint: board("Available presets: {setups}. Available machines: {machines}."),
  personVaultLabel: board("Existing vault"),
  personVaultAbout: board("Use an existing vault folder on the main machine. Leave blank to create a new vault."),
  retireChoicesAbout: board("Remove machine syncs vault copies before removing a working machine. This machine is lost or broken unlocks Remove lost machine, which skips syncing and loses unsynced changes"),
  presetModelMissing: board("choose a model"),

  // A press that removes or retires something asks once, in place.
  confirmRemoveSetup: board("Remove {setup}?"),
  confirmRemoveLogin: board("Remove this subscription login?"),
  confirmRemoveTool: board("Remove {tool} from {person}'s tools?"),
  confirmRetire: board("Remove {machine}? The Hub will permanently disconnect it."),
  confirmUpdate: board("Update every machine to {version}?"),
  // Plain names on the Board for settings whose own names come from the specs; the help line still names them.
  settingEmptyDefault: board("Default"),

  // Board help lines for settings whose control already shows the unit or the choices; the install's own list keeps
  // the longer lines, which say them, since it shows a bare value.
  helpCheckEvery: board("How often to refresh warnings on the Status page."),
  helpFreshCheckAfter: board("Run a new check when opening Status if the last one is older than this."),
  helpLogLevel: board("How much detail to keep in logs and Board history."),
  helpFileWait: board("Messages carry on without files that take longer."),
  helpFastRead: board("How often to check active Discord chats for new messages."),
  helpRecentFor: board("How long a Discord chat stays active after its last message."),
  helpSlowRead: board("How often to check inactive Discord chats for new messages."),
  helpRetryStart: board("How long to wait before retrying a failed post."),
  helpRetryMost: board("Maximum wait time between retries for a failed post."),
  helpWhileWorking: board("Show a full status card or just a reaction while an agent is working."),
  helpAfterAnswer: board("Keep, shrink, or remove the status card once the reply is sent."),
  helpDetail: board("How much detail to show for each step on the status card."),
  helpEditPace: board("Minimum time between routine status card updates."),
  helpIdleTime: board("Show when the last step finished if no new step starts within this time."),
  helpPieceLength: board("Splits long audio into parts of this size, or sends whole if zero."),
  helpRetryWait: board("How long to wait before retrying a failed voice message or download."),
  helpChannelRead: board("How often to check Discord for manually changed channels."),
  helpDeletePreviewTime: board("How long a delete preview stays valid before expiring."),
  helpProviderRetry: board("How long to wait before retrying a rejected login or failing provider."),
  helpLoginLinkLife: board("How long a sign-in link and code remain valid."),
  helpChatgptReading: board("How often to check ChatGPT subscription usage."),
  helpCreditRetry: board("How often to retry an API key that ran out of credit."),
  helpKeptRunningGeneral: board("Staying active gives faster replies but uses memory all the time."),
  helpKeptRunning: board("Staying active gives faster replies but uses memory all the time."),
  helpOverMemoryChats: board("When off, the Hub warns you instead of stopping them."),
  helpOwnPrograms: board("Automatically start, stop, or clean up background parts when needed."),
  helpOwnMessages: board("Update or clean up status cards and reactions automatically."),
  helpHarvestTime: board("When the nightly harvest runs, in the household's time zone."),
  helpHarvestSilence: board("Stop a harvest that makes no progress for this long."),
  helpHarvestLimit: board("Longest a harvest can run unless a chat sets its own limit."),
  helpSpendPeriod: board("Timeframe for spending totals on Status and chat pages."),
  helpFinishedHelpers: board("Deletes a worker's folder when done; failed ones stay for a few days."),
  helpInstallSteps: board("Sets up Grafana, vault, shared notes, and database without overwriting."),
  helpDiskNeeded: board("Treat a disk as full when free space drops below this amount."),
  helpStallTime: board("Restart a chat or background part if it stops responding for this long."),
  helpCommandLimit: board("Restart the chat if a single tool action runs longer than this."),
  helpConnectionWait: board("Reconnect a chat if its connection drops or stays silent for this long."),
  helpChartHistory: board("How long charts keep data after history is archived to backups."),
  helpGrafanaMemory: board("Maximum memory Grafana can use."),
  helpGrafanaFrontMemory: board("Maximum memory Grafana's interface can use."),

  // A pla preset's three lines, by what each does.
  planLineBackground: board("Pause background work at"),
  planLineNotice: board("Notify everyone at"),
  planLineHold: board("Pause all messages at"),
  unitPlanPercent: board("percent used"),

  // The add forms of Logins and prices and of Tools, each folded under its own name.
  settingsAddLogin: board("Add subscription account"),
  settingsAddTool: board("Add tool"),
  toolSignInDetails: board("Sign-in details"),

  // What a closed section holds, beside its name.
  councilSeatsPlaceholder: board("Default: {n} seats"),
  personCouncilAbout: board("Enter one seat per line as preset | machine | angle. Machine and angle are optional."),
  personCouncilsAbout: board("Enter one council per line: name, colon, then seats as preset | machine | angle separated by semicolons."),
  personSeatsAbout: board("Number of seats using their default preset when no default council is set."),
  retireGoneAbout: board("Remove machine syncs vault copies before removing a working machine. Remove lost machine removes a lost or broken machine immediately and loses unsynced changes"),
  presetRoomAboutBoard: board("How much history a chat keeps before summarising older messages. Larger limits allow longer conversations, but increase startup reading and cost"),

  confirmRemovePending: board("Decline {machine}? Its name will be available again"),
};

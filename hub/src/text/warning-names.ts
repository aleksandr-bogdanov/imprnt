import type { LineKey } from "./catalog.ts";

/**
 * Each line a warning may be stored with, and the two lines that name it from that line's slots (BD21): its title, the
 * thing and where it is, and its state in a few words. A warning is raised only with a line listed here, so every kind
 * has its title and state; a key that stored warnings or history may still name stays listed.
 */
export const WARNING_NAMES = {
  strangerWhat: ["strangerTitle", "strangerValue"], slotsAboveWhat: ["slotsAboveTitle", "slotsAboveValue"], engineMissingWhat: ["engineMissingTitle", "engineMissingValue"],
  twiceWhat: ["twiceTitle", "twiceValue"], loginBrokenWhat: ["loginBrokenTitle", "loginBrokenValue"], backupActionFailed: ["backupFailedTitle", "backupFailedValue"],
  statusBackupFailedOnce: ["backupFailedTitle", "backupFailedOnceValue"], lostWhat: ["lostTitle", "lostValue"], syncFailedWhat: ["syncFailedTitle", "syncFailedValue"],
  harvestFailedWarning: ["harvestFailedTitle", "harvestFailedValue"], harvestBehindWarning: ["harvestFailedTitle", "harvestBehindValue"],
  harvestBehindWhy: ["harvestFailedTitle", "harvestBehindValue"], lateWhat: ["lateTitle", "lateValue"],
  harvestStillRunning: ["harvestFailedTitle", "harvestRunningValue"], unknownWaitWhat: ["twiceTitle", "waitUnknownValue"],
  syncFilesWhat: ["syncFailedTitle", "syncFilesValue"], syncOffWhat: ["syncOffTitle", "syncOffValue"], syncTwoVersions: ["syncClashTitle", "syncClashValue"],
  annexMissingWhat: ["annexMissingTitle", "annexMissingValue"], channelHiddenWhat: ["channelHiddenTitle", "channelHiddenValue"],
  councilStuckBoard: ["councilTitle", "councilStuckValue"], councilNotErasedBoard: ["councilNamedTitle", "councilNotErasedValue"],
  creditWhat: ["keyTitle", "creditValue"], keyRefusedWhat: ["keyTitle", "keyRefusedValue"],
  failingWhat: ["providerTitle", "failingValue"], failingWhatOne: ["providerTitle", "failingOneValue"], planNoticeWhat: ["planTitle", "planNoticeValue"],
  effortWarning: ["effortTitle", "effortValue"], presetUnusedWhat: ["presetUnusedTitle", "presetUnusedValue"],
  engineOldWhat: ["engineMissingTitle", "engineOldValue"], engineUnreadWhat: ["engineMissingTitle", "engineUnreadValue"],
  programMissingWhat: ["programTitle", "programMissingValue"], programUnreadWhat: ["programTitle", "programUnreadValue"], programOldWhat: ["programTitle", "programOldValue"],
  grafanaNoDocker: ["chartsTitle", "chartsNoDockerValue"], grafanaDockerDenied: ["chartsTitle", "chartsDockerDeniedValue"],
  grafanaDockerSignIn: ["chartsTitle", "chartsDockerSignInValue"], grafanaDockerStopped: ["chartsTitle", "chartsDockerStoppedValue"],
  grafanaTaken: ["chartsTitle", "chartsTakenValue"],
  grafanaChartsFail: ["dashboardTitle", "dashboardFailsValue"], installNeedsTerminal: ["installTitle", "installTerminalValue"],
  overMemoryWhat: ["chatOnTitle", "overMemoryValue"], sessionEndsWhat: ["chatOnTitle", "sessionEndsValue"], pressureUnreadable: ["memoryTitle", "pressureValue"],
  slotsKeptWhat: ["keptTitle", "keptValue"], slotsBelowWhat: ["slotsAboveTitle", "slotsBelowValue"],
  repairVaultBroken: ["vaultTitle", "vaultBrokenValue"],
  rightsWhat: ["botTitle", "botRightsValue"], rightsNotJoined: ["botTitle", "botNotJoinedValue"], rightsAuditWhat: ["botTitle", "botRightsValue"],
  rightsChannelsWhat: ["botTitle", "botRightsValue"], rightsFilesWhat: ["botTitle", "botRightsValue"], rightsFolderHiddenWhat: ["botTitle", "botRightsValue"],
  rightsFolderRolesWhat: ["botTitle", "botRightsValue"], rightsRolesWhat: ["botTitle", "botRightsValue"],
  rightsThreadsWhat: ["botTitle", "botRightsValue"],
  secretNotSetWhat: ["secretTitle", "secretNotSetValue"], secretRestoredWhat: ["secretsRestoredTitle", "secretsRestoredValue"],
  secretUnreadableWhat: ["secretOnTitle", "secretUnreadableValue"], secretGoneWhat: ["secretsGoneTitle", "secretsGoneValue"],
  toolBrokenWhat: ["toolTitle", "toolBrokenValue"], recognizerFailedWhat: ["voiceTitle", "voiceFailedValue"], repairAdmin: ["adminTitle", "adminValue"],
  listensWideWhat: ["partTitle", "listensWideValue"], databaseSilentWhat: ["databaseTitle", "databaseSilentValue"],
  settingsUnreadableWhat: ["settingsTitle", "settingsUnreadableValue"], tailscaleDownWhat: ["tailscaleTitle", "tailscaleDownValue"],
  lineSetupChanged: ["setupTitle", "setupChangedValue"], lineSetupGone: ["setupTitle", "setupGoneValue"],
  repairStopsEachStart: ["repairPartTitle", "repairStopsValue"], repairLastFailed: ["repairProblemTitle", "repairFailedValue"],
  repairPermissionOff: ["repairProblemTitle", "repairOffValue"], repairTooOften: ["repairPartOnTitle", "repairOftenValue"],
  repairKeychain: ["keychainTitle", "keychainValue"], repairEngineLogin: ["engineLoginTitle", "engineLoginValue"],
  repairDiskFull: ["diskTitle", "diskFullValue"], repairDiskFullSending: ["diskTitle", "diskFullValue"],
  pluginBrokenWhat: ["pluginTitle", "pluginBrokenValue"], pluginFailedWhat: ["pluginTitle", "pluginFailedValue"], pluginJobFailedWhat: ["pluginTitle", "pluginJobFailedValue"],
  backupRemovalFailed: ["removalTitle", "removalValue"],
} as const satisfies Partial<Record<LineKey, readonly [LineKey, LineKey]>>;

/** The lines a plugin raises its warnings with, declared where the plugin's words are. */
export interface PluginWarnings {}

/** A line a warning is raised with. */
export type WarningLine = keyof typeof WARNING_NAMES | keyof PluginWarnings;

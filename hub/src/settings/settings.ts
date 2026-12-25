import { TOOL_HTTPS_PORT } from "../tailscale.ts";
import { INSTRUCTION_CHARACTERS, instructionOverflow } from "../instructions/instructions.ts";
import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { homeAt, linkFree, writeInHome } from "../home.ts";
import { dirname } from "node:path";
import { agentsFromFile, compactionText, DEFAULT_AGENTS, parseCompaction, type Agents, type Compaction } from "../engines/presets.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";

// The Hub's settings: every one has its default here, in code, and the settings file holds only what a person changed
// (IH07 X16). One writer saves them, and it refuses a save made from an older version of the file (BD46) and any save on
// a machine whose settings are a copy (BD47). Nothing caches them: every reader reads the file, so a saved setting works
// from the next request with no restart (BD14).

export const LEVELS = ["debug", "info", "warning", "error"] as const;
export type Level = (typeof LEVELS)[number];

export interface Settings {
  /** null: the machine's Tailscale address. */
  address: string | null;
  port: number;
  otherNames: string[];
  timeZone: string;
  checkEvery: number;
  freshCheckAfter: number;
  /** null: no Dashboards page. */
  dashboards: string | null;
  logLevel: Level;
  /** Page 201's numbers (MS29 MS30 MS11 MS20 MS21). */
  fileWait: number;
  fastRead: number;
  recentFor: number;
  slowRead: number;
  chatHistoryDays: number;
  historyHours: number;
  historyMessages: number;
  historySize: number;
  retryStart: number;
  retryMost: number;
  triesBeforeTelling: number;
  /** Page 202's choices, the global default every chat follows unless it has its own (PC12 PC17 PC20), and its two times (PC05 PC07). */
  afterAnswer: AfterAnswer;
  detail: Detail;
  editPace: number;
  idleTime: number;
  /** Page 203's recognizer and its numbers (VN03 VN04 VN05 VN08 VN11), the image reader (VN20) and the delete setting (VN33). */
  recognizer: Recognizers;
  recognizerModel: string;
  pieceLength: number;
  retryWait: number;
  retryWindow: number;
  imageReader: string | null;
  deleteAfter: number;
  /** Page 204's (CH14 CH60 CH49 CH48): how often the channel list is read, in seconds; how long a delete preview works, in minutes; the household's compaction; the suggest share, in percent. */
  channelRead: number;
  deletePreviewTime: number;
  compaction: Compaction;
  suggestShare: number;
  /** Page 206's (CT05 CT17): how many times in a row a cut-off turn carries on by itself, and how often a turn whose end is not known is looked at again, in seconds. */
  carryOnInARow: number;
  lookAgainEvery: number;
  /** Page 200's: how many days an added machine goes unseen before its card offers Retire as lost (IH33). */
  goneAfter: number;
  joinKeyLife: number;
  /** Page 208's (LG28 LG07 LG40 LG17): Retry, Failures before telling, Login link life and Credit retry in minutes or counts, Spend period in days. */
  providerRetry: number;
  failuresBeforeTelling: number;
  loginLinkLife: number;
  creditRetry: number;
  spendPeriod: number;
  /** Page 209's (WK12 WK14 WK35): whether a worker's own folder is removed when it ends, how many days a failed or stopped one's is kept first, and its two silence lines in minutes. */
  finishedHelpers: OnOff;
  failedHelperDays: number;
  quietLine: number;
  longAttemptLine: number;
  /** Page 213's (SY10 SY15 SY17 SY14 SY19): Extra sync every, Report failed sync after and Longest single sync in minutes, Sync attempts in a row, and the permission to keep notes in sync. */
  syncInterval: number;
  noticeAfter: number;
  longestRun: number;
  sendTries: number;
  vaultSync: OnOff;
  /** Page 205's household default (SL03): whether a chat with no choice of its own is kept running. */
  /** A General's default between messages, apart from every other chat's (SL02). */
  keptRunningGeneral: KeptRunning;
  keptRunning: KeptRunning;
  /** Page 221's: the folder the zone has in every vault, as a vault path, set at the install (SZ20). */
  zoneFolder: string;
  /** The Over-memory chats permission (SL26 X08): whether a chat over its own memory limit is stopped. */
  overMemoryChats: OnOff;
  /** Page 214's, all on the Backup page (BK05 BK36 BK06 BK07 BK12 BK13 BK25 BK26 BK23 BK24): the daily time as HH:MM and its zone,
   * the two switches, the full copy period, the two counts, the retry waits in minutes, the check period in days, the
   * warning time in hours, and Back up secrets. */
  backupTime: string;
  backupZone: string;
  backupDaily: OnOff;
  backupFull: OnOff;
  backupFullPeriod: string;
  backupDailyKeep: number;
  backupFullKeep: number;
  backupFirstRetry: number;
  backupLongestRetry: number;
  backupCheckPeriod: number;
  backupWarningTime: number;
  backupSecrets: OnOff;
  /** Page 211's (AM12 AM25 AM26): how many messages in a row a chain may hold, how many messages and workers in all, and the most characters one message holds. */
  hopLimit: number;
  chainLimit: number;
  messageLength: number;
  /** Page 210's (CO16 CO32 CO11): the checkpoint in minutes, how many hours seats stay after a council completes, and the most seats one council may have. */
  checkpoint: number;
  seatKeep: number;
  mostSeats: number;
  /** Page 000's permissions (X08) that this unit reads: each on or off. */
  ownPrograms: OnOff;
  stuckWork: OnOff;
  ownMessages: OnOff;
  installSteps: OnOff;
  oldHistory: OnOff;
  voiceNotes: OnOff;
  backups: OnOff;
  /** The free disk space below which a disk is full for the Hub, in GB (SR16). */
  diskNeeded: number;
  /** Page 215's (SR30 SR05 SR14 SR34): tries, the waits before the second and third in minutes, the stall time and the command limit in minutes, repairs a day, and the connection wait in minutes. */
  repairTries: number;
  repairWaits: number[];
  stallTime: number;
  commandLimit: number;
  repairsADay: number;
  connectionWait: number;
  /** Page 217's (GF16 GF18 GF15): Grafana's port, the chart history in years, and the two memory limits in MB. */
  grafanaPort: number;
  chartHistory: number;
  grafanaMemory: number;
  grafanaFrontMemory: number;
  /** Page 104's (HV01 HV15 HV28): the daily harvest's time as HH:MM in the household's zone, the silence stop and the
   * time limit in minutes, and how many days a chat's oldest unharvested message may be before the Board warns. */
  harvestTime: string;
  harvestSilence: number;
  harvestLimit: number;
  harvestBehind: number;
  /** The household's harvest, which each chat follows until it sets its own (HV05 HV42). */
  harvestMode: HarvestMode;
}

export const ON_OFF = ["on", "off"] as const;
export type OnOff = (typeof ON_OFF)[number];

export const KEPT_RUNNING = ["per-message", "kept"] as const;
export type KeptRunning = (typeof KEPT_RUNNING)[number];

export const RECOGNIZERS = ["none", "parakeet", "deepgram"] as const;
export type Recognizers = (typeof RECOGNIZERS)[number];
/** When the Hub compacts a chat by itself (CH49): never, at a share of the model's room, at a size in tokens, or after a quiet time in minutes. */
// The compaction setting is the household's, and each preset may hold its own (CH49 EN03), so its words live with the presets.
export { compactionText, parseCompaction, type Compaction };

/** When a chat is harvested (HV05): every night; only before a compact, after an engine change and when asked; or never. */
export const HARVEST_MODES = ["nightly", "compact", "never"] as const;
export type HarvestMode = (typeof HARVEST_MODES)[number];
/** A chat's harvest: its own, or the household's while it has none (HV42). */
export const harvestModeOf = (chat: { harvest_mode?: HarvestMode | null }, s: Pick<Settings, "harvestMode">): HarvestMode => chat.harvest_mode ?? s.harvestMode;

/** What a chat shows while the AI works: the step under way, that step with what it was given, or every step so far (PC17). */
export const DETAILS = ["actions", "full", "trail"] as const;
export type Detail = (typeof DETAILS)[number];
/** What stays under the reply: nothing, the done line, or that line with every step of the turn (PC12). */
export const AFTER_ANSWER = ["remove", "line", "trail"] as const;
export type AfterAnswer = (typeof AFTER_ANSWER)[number];

/** Progress in chat as the file holds it: an older Hub's words are no longer choices, and each is read as the one in its place. */
export const heldProgress = (text: string) => JSON.parse(text) as { whileWorking?: unknown; detail?: unknown; afterAnswer?: unknown };
/** An hourglass and the time alone are the current step, and every event is every step. */
export const detailNow = (whileWorking: unknown, detail: unknown) => whileWorking === "reaction" || detail === "off" || detail === undefined ? "actions" : detail === "everything" ? "trail" : detail;
/**
 * Keep left the card as it was while the AI worked: the current step alone says nothing once the reply is there, so it is
 * the one line, and any more than that is every step. A file that names nothing held Keep, that Hub's default.
 */
export const afterNow = (whileWorking: unknown, detail: unknown, after: unknown) => after === undefined || after === "keep"
  ? (detailNow(whileWorking, detail) === "actions" ? "line" : "trail") : after === "full" || after === "everything" ? "trail" : after;
/** Whether an older Hub wrote the file last: this one always names what stays after the reply. */
export const olderProgress = (text: string): boolean => {
  const held = heldProgress(text);
  return held.whileWorking !== undefined || held.detail === "off" || held.detail === "everything" || afterNow(undefined, undefined, held.afterAnswer) !== held.afterAnswer;
};

/** One of a fixed list of words, as typed. */
export const choiceOf = <T extends string>(choices: readonly T[]) => kindOf((text: string): { value: T } | { reason: Line } => {
  const t = text.trim().toLowerCase();
  return (choices as readonly string[]).includes(t) ? { value: t as T } : { reason: line("badChoice", { choices: choices.join(", ") }) };
}, { kind: "choice", choices });

/** The refusal a whole number names, which also names its unit. */
export type WholeBad = "badMinutes" | "badPort" | "badSeconds" | "badHours" | "badMessages" | "badPercent" | "badTries" | "badDays" | "badCopies" | "badCharacters" | "badSeats" | "badYears" | "badMegabytes" | "badGigabytes";

/**
 * What a form needs to know of a setting's values to offer a fitting control: a whole number in a range, one of a closed
 * list of words, a time zone, or any text. Read from the parser itself, so the control and the check never disagree.
 */
export type ValueKind = { kind: "whole"; min: number; max: number; bad: WholeBad } | { kind: "choice"; choices: readonly string[] } | { kind: "zone" } | { kind: "text" };
const KINDS = new WeakMap<object, ValueKind>();
function kindOf<F extends object>(parse: F, kind: ValueKind): F { KINDS.set(parse, kind); return parse; }
export const valueKind = (key: SettingKey): ValueKind => KINDS.get(SETTINGS[key].parse) ?? { kind: "text" };

export type SettingKey = keyof Settings;

/** Where a person changes a setting: on the Board's Settings page, on its Backup page, or, for the Board's own address, at the install (X16). */
export type Where = "board" | "backup" | "file";

export interface SettingDef<K extends SettingKey = SettingKey> {
  where: Where;
  label: LineKey;
  about: LineKey;
  /** The value typed into a form or at the install, made into the setting's value, or the reason it is not one. */
  parse(text: string): { value: Settings[K] } | { reason: Line };
  /** The value as a form or the install shows it. */
  text(value: Settings[K]): string;
}

/** The machine's own time zone, which is the household's until a person picks one. */
export const machineZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export const DEFAULTS = (): Settings => ({
  address: null,
  port: 1337,
  otherNames: [],
  timeZone: machineZone(),
  checkEvery: 60,
  freshCheckAfter: 10,
  dashboards: null,
  logLevel: "info",
  fileWait: 60,
  fastRead: 1,
  recentFor: 15,
  slowRead: 5,
  chatHistoryDays: 90,
  historyHours: 24,
  historyMessages: 30,
  historySize: 5,
  retryStart: 30,
  retryMost: 15,
  triesBeforeTelling: 5,
  afterAnswer: "line",
  detail: "actions",
  editPace: 10,
  idleTime: 2,
  recognizer: "none",
  recognizerModel: "",
  pieceLength: 60,
  retryWait: 5,
  retryWindow: 24,
  imageReader: null,
  deleteAfter: 0,
  channelRead: 30,
  deletePreviewTime: 60,
  compaction: { mode: "size", tokens: 200_000 },
  suggestShare: 50,
  carryOnInARow: 1,
  lookAgainEvery: 5,
  goneAfter: 7,
  joinKeyLife: 15,
  providerRetry: 5,
  failuresBeforeTelling: 2,
  loginLinkLife: 15,
  creditRetry: 30,
  spendPeriod: 7,
  finishedHelpers: "on",
  failedHelperDays: 7,
  quietLine: 5,
  longAttemptLine: 30,
  syncInterval: 15,
  noticeAfter: 30,
  longestRun: 30,
  sendTries: 3,
  vaultSync: "on",
  keptRunningGeneral: "kept",
  keptRunning: "per-message",
  zoneFolder: "wiki/household",
  overMemoryChats: "on",
  backupTime: "03:00",
  backupZone: machineZone(),
  backupDaily: "on",
  backupFull: "on",
  backupFullPeriod: "1 month",
  backupDailyKeep: 365,
  backupFullKeep: 12,
  backupFirstRetry: 15,
  backupLongestRetry: 240,
  backupCheckPeriod: 7,
  backupWarningTime: 48,
  backupSecrets: "off",
  hopLimit: 8,
  chainLimit: 32,
  messageLength: 20_000,
  checkpoint: 10,
  seatKeep: 24,
  mostSeats: 12,
  ownPrograms: "on",
  stuckWork: "on",
  ownMessages: "on",
  installSteps: "on",
  oldHistory: "off",
  voiceNotes: "on",
  backups: "on",
  // The one permission off by default (X08).
  diskNeeded: 1,
  repairTries: 3,
  repairWaits: [5, 30],
  stallTime: 30,
  commandLimit: 120,
  repairsADay: 5,
  connectionWait: 5,
  grafanaPort: 3000,
  chartHistory: 2,
  grafanaMemory: 768,
  grafanaFrontMemory: 64,
  harvestTime: "03:00",
  harvestSilence: 5,
  harvestLimit: 60,
  harvestBehind: 2,
  harvestMode: "nightly",
});

/** A time zone as typed, or why it is not one. */
const zoneOf = kindOf(function zoneOf(text: string): { value: string } | { reason: Line } {
  const t = text.trim();
  try {
    if (!t) throw new Error("empty");
    return { value: new Intl.DateTimeFormat("en", { timeZone: t }).resolvedOptions().timeZone };
  } catch { return { reason: line("badZone") }; }
}, { kind: "zone" });

/** A full copy period as typed: a whole number of days, weeks or months, such as 1 month (BK07). */
export const PERIOD = /^([1-9]\d{0,2}) (day|week|month)s?$/;

const whole = (min: number, max: number, bad: WholeBad) => kindOf((text: string): { value: number } | { reason: Line } => {
  const t = text.trim();
  const n = Number(t);
  return /^\d+$/.test(t) && n >= min && n <= max ? { value: n } : { reason: line(bad, { min, max }) };
}, { kind: "whole", min, max, bad });

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

export const SETTINGS: { [K in SettingKey]: SettingDef<K> } = {
  address: {
    where: "file", label: "settingAddress", about: "settingAddressAbout",
    parse: (text) => {
      const t = text.trim();
      if (t === "") return { value: null };
      return IPV4.test(t) ? { value: t } : { reason: line("badAddress") };
    },
    text: (v) => v ?? "",
  },
  port: { where: "file", label: "settingPort", about: "settingPortAbout", parse: text => Number(text) === TOOL_HTTPS_PORT ? { reason: line("reservedHttpsPort", { port: TOOL_HTTPS_PORT }) } : whole(1, 65535, "badPort")(text), text: String },
  otherNames: {
    where: "file", label: "settingOtherNames", about: "settingOtherNamesAbout",
    parse: (text) => {
      const names = text.split(",").map((n) => n.trim().toLowerCase()).filter(Boolean);
      const bad = names.find((n) => !HOST.test(n));
      return bad === undefined ? { value: names } : { reason: line("badName") };
    },
    text: (v) => v.join(", "),
  },
  timeZone: { where: "board", label: "settingTimeZone", about: "settingTimeZoneAbout", parse: zoneOf, text: String },
  checkEvery: { where: "board", label: "settingCheckEvery", about: "settingCheckEveryAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  freshCheckAfter: { where: "board", label: "settingFreshCheckAfter", about: "settingFreshCheckAfterAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  dashboards: {
    where: "board", label: "settingDashboards", about: "settingDashboardsAbout",
    parse: (text) => {
      const t = text.trim();
      if (t === "") return { value: null };
      try {
        const u = new URL(t);
        if (u.protocol === "http:" || u.protocol === "https:") return { value: t };
      } catch { /* not an address */ }
      return { reason: line("badUrl") };
    },
    text: (v) => v ?? "",
  },
  logLevel: {
    where: "board", label: "settingLogLevel", about: "settingLogLevelAbout",
    parse: kindOf((text: string): { value: Level } | { reason: Line } => {
      const t = text.trim().toLowerCase();
      return (LEVELS as readonly string[]).includes(t) ? { value: t as Level } : { reason: line("badLevel") };
    }, { kind: "choice", choices: LEVELS }),
    text: String,
  },
  fileWait: { where: "board", label: "settingFileWait", about: "settingFileWaitAbout", parse: whole(1, 3600, "badSeconds"), text: String },
  fastRead: { where: "board", label: "settingFastRead", about: "settingFastReadAbout", parse: whole(1, 60, "badSeconds"), text: String },
  recentFor: { where: "board", label: "settingRecentFor", about: "settingRecentForAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  slowRead: { where: "board", label: "settingSlowRead", about: "settingSlowReadAbout", parse: whole(1, 600, "badSeconds"), text: String },
  chatHistoryDays: { where: "board", label: "settingChatHistoryDays", about: "settingChatHistoryDaysAbout", parse: whole(1, 36500, "badDays"), text: String },
  historyHours: { where: "board", label: "settingHistoryHours", about: "settingHistoryHoursAbout", parse: whole(0, 720, "badHours"), text: String },
  historyMessages: { where: "board", label: "settingHistoryMessages", about: "settingHistoryMessagesAbout", parse: whole(0, 1000, "badMessages"), text: String },
  historySize: { where: "board", label: "settingHistorySize", about: "settingHistorySizeAbout", parse: whole(1, 50, "badPercent"), text: String },
  retryStart: { where: "board", label: "settingRetryStart", about: "settingRetryStartAbout", parse: whole(1, 3600, "badSeconds"), text: String },
  retryMost: { where: "board", label: "settingRetryMost", about: "settingRetryMostAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  triesBeforeTelling: { where: "board", label: "settingTriesBeforeTelling", about: "settingTriesBeforeTellingAbout", parse: whole(1, 100, "badTries"), text: String },
  afterAnswer: { where: "board", label: "settingAfterAnswer", about: "settingAfterAnswerAbout", parse: choiceOf(AFTER_ANSWER), text: String },
  detail: { where: "board", label: "settingDetail", about: "settingDetailAbout", parse: choiceOf(DETAILS), text: String },
  editPace: { where: "board", label: "settingEditPace", about: "settingEditPaceAbout", parse: whole(1, 600, "badSeconds"), text: String },
  idleTime: { where: "board", label: "settingIdleTime", about: "settingIdleTimeAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  recognizer: { where: "board", label: "settingRecognizer", about: "settingRecognizerAbout", parse: choiceOf(RECOGNIZERS), text: String },
  recognizerModel: { where: "board", label: "settingRecognizerModel", about: "settingRecognizerModelAbout", parse: (text) => ({ value: text.trim() }), text: String },
  pieceLength: { where: "board", label: "settingPieceLength", about: "settingPieceLengthAbout", parse: whole(0, 3600, "badSeconds"), text: String },
  retryWait: { where: "board", label: "settingRetryWait", about: "settingRetryWaitAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  retryWindow: { where: "board", label: "settingRetryWindow", about: "settingRetryWindowAbout", parse: whole(1, 720, "badHours"), text: String },
  imageReader: { where: "board", label: "settingImageReader", about: "settingImageReaderAbout", parse: (text) => ({ value: text.trim() || null }), text: (v) => v ?? "" },
  deleteAfter: { where: "board", label: "settingDeleteAfter", about: "settingDeleteAfterAbout", parse: whole(0, 3650, "badDays"), text: String },
  channelRead: { where: "board", label: "settingChannelRead", about: "settingChannelReadAbout", parse: whole(5, 3600, "badSeconds"), text: String },
  deletePreviewTime: { where: "board", label: "settingDeletePreviewTime", about: "settingDeletePreviewTimeAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  compaction: { where: "board", label: "settingCompaction", about: "settingCompactionAbout", parse: parseCompaction, text: compactionText },
  suggestShare: { where: "board", label: "settingSuggestShare", about: "settingSuggestShareAbout", parse: whole(1, 100, "badPercent"), text: String },
  carryOnInARow: { where: "board", label: "settingCarryOnInARow", about: "settingCarryOnInARowAbout", parse: whole(0, 10, "badTries"), text: String },
  lookAgainEvery: { where: "board", label: "settingLookAgainEvery", about: "settingLookAgainEveryAbout", parse: whole(1, 3600, "badSeconds"), text: String },
  joinKeyLife: { where: "board", label: "settingJoinKeyLife", about: "settingJoinKeyLifeAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  goneAfter: { where: "board", label: "settingGoneAfter", about: "settingGoneAfterAbout", parse: whole(1, 365, "badDays"), text: String },
  providerRetry: { where: "board", label: "settingProviderRetry", about: "settingProviderRetryAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  failuresBeforeTelling: { where: "board", label: "settingFailuresBeforeTelling", about: "settingFailuresBeforeTellingAbout", parse: whole(1, 100, "badTries"), text: String },
  loginLinkLife: { where: "board", label: "settingLoginLinkLife", about: "settingLoginLinkLifeAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  creditRetry: { where: "board", label: "settingCreditRetry", about: "settingCreditRetryAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  spendPeriod: { where: "board", label: "settingSpendPeriod", about: "settingSpendPeriodAbout", parse: whole(1, 366, "badDays"), text: String },
  finishedHelpers: { where: "board", label: "settingFinishedHelpers", about: "settingFinishedHelpersAbout", parse: choiceOf(ON_OFF), text: String },
  failedHelperDays: { where: "board", label: "settingFailedHelperDays", about: "settingFailedHelperDaysAbout", parse: whole(1, 365, "badDays"), text: String },
  quietLine: { where: "board", label: "settingQuietLine", about: "settingQuietLineAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  longAttemptLine: { where: "board", label: "settingLongAttemptLine", about: "settingLongAttemptLineAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  syncInterval: { where: "board", label: "settingSyncInterval", about: "settingSyncIntervalAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  noticeAfter: { where: "board", label: "settingNoticeAfter", about: "settingNoticeAfterAbout", parse: whole(1, 10080, "badMinutes"), text: String },
  longestRun: { where: "board", label: "settingLongestRun", about: "settingLongestRunAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  sendTries: { where: "board", label: "settingSendTries", about: "settingSendTriesAbout", parse: whole(1, 100, "badTries"), text: String },
  vaultSync: { where: "board", label: "settingVaultSync", about: "settingVaultSyncAbout", parse: choiceOf(ON_OFF), text: String },
  keptRunningGeneral: { where: "board", label: "settingKeptRunningGeneral", about: "settingKeptRunningGeneralAbout", parse: choiceOf(KEPT_RUNNING), text: String },
  keptRunning: { where: "board", label: "settingKeptRunning", about: "settingKeptRunningAbout", parse: choiceOf(KEPT_RUNNING), text: String },
  zoneFolder: {
    where: "file", label: "settingZoneFolder", about: "settingZoneFolderAbout",
    // One plain folder inside wiki/, the same in every vault, which a vault's settings declare as its shared folder.
    parse: (text) => /^wiki\/[a-z0-9][a-z0-9-]*$/.test(text.trim()) ? { value: text.trim() } : { reason: line("badZoneFolder") },
    text: String,
  },
  overMemoryChats: { where: "board", label: "settingOverMemoryChats", about: "settingOverMemoryChatsAbout", parse: choiceOf(ON_OFF), text: String },
  backupTime: {
    where: "backup", label: "settingBackupTime", about: "settingBackupTimeAbout",
    parse: (text) => { const t = text.trim(); return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? { value: t } : { reason: line("badBackupTime") }; },
    text: String,
  },
  backupZone: { where: "backup", label: "settingBackupZone", about: "settingBackupZoneAbout", parse: zoneOf, text: String },
  backupDaily: { where: "backup", label: "settingBackupDaily", about: "settingBackupDailyAbout", parse: choiceOf(ON_OFF), text: String },
  backupFull: { where: "backup", label: "settingBackupFull", about: "settingBackupFullAbout", parse: choiceOf(ON_OFF), text: String },
  backupFullPeriod: {
    where: "backup", label: "settingBackupFullPeriod", about: "settingBackupFullPeriodAbout",
    parse: (text) => { const m = text.trim().toLowerCase().match(PERIOD); return m ? { value: `${m[1]} ${m[2]}${m[1] === "1" ? "" : "s"}` } : { reason: line("badBackupPeriod") }; },
    text: String,
  },
  backupDailyKeep: { where: "backup", label: "settingBackupDailyKeep", about: "settingBackupDailyKeepAbout", parse: whole(1, 100_000, "badCopies"), text: String },
  backupFullKeep: { where: "backup", label: "settingBackupFullKeep", about: "settingBackupFullKeepAbout", parse: whole(1, 10_000, "badCopies"), text: String },
  backupFirstRetry: { where: "backup", label: "settingBackupFirstRetry", about: "settingBackupFirstRetryAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  backupLongestRetry: { where: "backup", label: "settingBackupLongestRetry", about: "settingBackupLongestRetryAbout", parse: whole(1, 10_080, "badMinutes"), text: String },
  backupCheckPeriod: { where: "backup", label: "settingBackupCheckPeriod", about: "settingBackupCheckPeriodAbout", parse: whole(1, 366, "badDays"), text: String },
  backupWarningTime: { where: "backup", label: "settingBackupWarningTime", about: "settingBackupWarningTimeAbout", parse: whole(1, 8784, "badHours"), text: String },
  backupSecrets: { where: "backup", label: "settingBackupSecrets", about: "settingBackupSecretsAbout", parse: choiceOf(ON_OFF), text: String },
  hopLimit: { where: "board", label: "settingHopLimit", about: "settingHopLimitAbout", parse: whole(1, 100, "badMessages"), text: String },
  chainLimit: { where: "board", label: "settingChainLimit", about: "settingChainLimitAbout", parse: whole(1, 1000, "badMessages"), text: String },
  messageLength: { where: "board", label: "settingMessageLength", about: "settingMessageLengthAbout", parse: whole(1, 1_000_000, "badCharacters"), text: String },
  checkpoint: { where: "board", label: "settingCheckpoint", about: "settingCheckpointAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  seatKeep: { where: "board", label: "settingSeatKeep", about: "settingSeatKeepAbout", parse: whole(0, 720, "badHours"), text: String },
  mostSeats: { where: "board", label: "settingMostSeats", about: "settingMostSeatsAbout", parse: whole(1, 100, "badSeats"), text: String },
  ownPrograms: { where: "board", label: "settingOwnPrograms", about: "settingOwnProgramsAbout", parse: choiceOf(ON_OFF), text: String },
  stuckWork: { where: "board", label: "settingStuckWork", about: "settingStuckWorkAbout", parse: choiceOf(ON_OFF), text: String },
  ownMessages: { where: "board", label: "settingOwnMessages", about: "settingOwnMessagesAbout", parse: choiceOf(ON_OFF), text: String },
  installSteps: { where: "board", label: "settingInstallSteps", about: "settingInstallStepsAbout", parse: choiceOf(ON_OFF), text: String },
  oldHistory: { where: "board", label: "settingOldHistory", about: "settingOldHistoryAbout", parse: choiceOf(ON_OFF), text: String },
  voiceNotes: { where: "board", label: "settingVoiceNotes", about: "settingVoiceNotesAbout", parse: choiceOf(ON_OFF), text: String },
  backups: { where: "board", label: "settingBackups", about: "settingBackupsAbout", parse: choiceOf(ON_OFF), text: String },
  diskNeeded: { where: "board", label: "settingDiskNeeded", about: "settingDiskNeededAbout", parse: whole(1, 10_000, "badGigabytes"), text: String },
  repairTries: { where: "board", label: "settingRepairTries", about: "settingRepairTriesAbout", parse: whole(1, 100, "badTries"), text: String },
  repairWaits: {
    where: "board", label: "settingRepairWaits", about: "settingRepairWaitsAbout",
    // One wait before each try after the first: as many as Repair tries less one, the last one used for any more.
    parse: (text) => {
      const parts = text.split(",").map((p) => p.trim());
      return parts.length && parts.every((p) => /^\d+$/.test(p) && Number(p) >= 1 && Number(p) <= 10_080) ? { value: parts.map(Number) } : { reason: line("badWaits") };
    },
    text: (v) => v.join(", "),
  },
  stallTime: { where: "board", label: "settingStallTime", about: "settingStallTimeAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  commandLimit: { where: "board", label: "settingCommandLimit", about: "settingCommandLimitAbout", parse: whole(1, 10_080, "badMinutes"), text: String },
  repairsADay: { where: "board", label: "settingRepairsADay", about: "settingRepairsADayAbout", parse: whole(1, 1000, "badTries"), text: String },
  connectionWait: { where: "board", label: "settingConnectionWait", about: "settingConnectionWaitAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  grafanaPort: { where: "board", label: "settingGrafanaPort", about: "settingGrafanaPortAbout", parse: whole(1, 65535, "badPort"), text: String },
  chartHistory: { where: "board", label: "settingChartHistory", about: "settingChartHistoryAbout", parse: whole(1, 100, "badYears"), text: String },
  grafanaMemory: { where: "board", label: "settingGrafanaMemory", about: "settingGrafanaMemoryAbout", parse: whole(64, 768, "badMegabytes"), text: String },
  grafanaFrontMemory: { where: "board", label: "settingGrafanaFrontMemory", about: "settingGrafanaFrontMemoryAbout", parse: whole(16, 64, "badMegabytes"), text: String },
  harvestTime: {
    where: "board", label: "settingHarvestTime", about: "settingHarvestTimeAbout",
    parse: (text) => { const t = text.trim(); return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? { value: t } : { reason: line("badBackupTime") }; },
    text: String,
  },
  harvestSilence: { where: "board", label: "settingHarvestSilence", about: "settingHarvestSilenceAbout", parse: whole(1, 1440, "badMinutes"), text: String },
  harvestLimit: { where: "board", label: "settingHarvestLimit", about: "settingHarvestLimitAbout", parse: whole(1, 10_080, "badMinutes"), text: String },
  harvestBehind: { where: "board", label: "settingHarvestBehind", about: "settingHarvestBehindAbout", parse: whole(1, 366, "badDays"), text: String },
  harvestMode: { where: "board", label: "chatHarvestHeading", about: "settingHarvestModeAbout", parse: choiceOf(HARVEST_MODES), text: String },
};

export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

/** The permissions of page 000 (X08): each is a setting, on or off. */
export type Permission = Extract<SettingKey, "ownPrograms" | "stuckWork" | "ownMessages" | "voiceNotes" | "installSteps" | "backups" | "overMemoryChats"
  | "finishedHelpers" | "oldHistory" | "vaultSync">;

/**
 * X08's one gate, which every repair-kind action asks, self-repair's and the existing loops' alike: whether the
 * household lets the Hub do this by itself. Off, the caller leaves the problem as it is.
 */
export const allowed = (settingsFile: string, p: Permission): boolean => readSettings(settingsFile).settings[p] === "on";

/** An unreadable permission is no authorization, including for callers reading the settings directly (X08). */
function unreadableSettings(): Settings {
  const settings = DEFAULTS();
  for (const key of ["ownPrograms", "stuckWork", "ownMessages", "voiceNotes", "installSteps", "backups", "overMemoryChats",
    "finishedHelpers", "oldHistory", "vaultSync"] as const) settings[key] = "off";
  settings.compaction = { mode: "off" };
  return settings;
}

export interface Read {
  settings: Settings;
  /** The agent setups, each person's default and the household's (EN07 EN08): a section of their own, not text fields. */
  agents: Agents;
  /** The file's fingerprint, which a page carries so a save from an older page is refused (BD46). */
  version: string;
  /** This machine holds only a copy of the settings (BD47). */
  copy: boolean;
  /** Why the file did not parse; defaults apply with automatic permissions off, and the check warns (X06 X08). */
  problem?: Line;
  /** The file's text as it was read, of which `version` is the fingerprint; "{}" for no file. */
  text: string;
  /** Each machine's own slot settings, by the machine's name, only what a person changed (SL10 SL11 SL26 SL28). */
  machines: Record<string, Partial<MachineSlots>>;
  /** The plugins switched on (PG03). */
  plugins: string[];
}

/** One machine's slot settings (page 205): Max working chats, Spare slots, Fewest slots, Margin and Own memory limit in MB, none for no limit. */
export interface MachineSlots { maxWorking: number; spare: number; fewest: number; margin: number; ownLimit: number | null }

export const MACHINE_SLOTS = (): MachineSlots => ({ maxWorking: 5, spare: 1, fewest: 2, margin: 1024, ownLimit: null });

/** What each machine setting takes, as typed: a whole number in its range, the own limit also nothing for none. */
export const SLOT_RANGES: Record<keyof MachineSlots, { min: number; max: number; bad: LineKey; none?: true }> = {
  maxWorking: { min: 1, max: 1000, bad: "badSlots" },
  spare: { min: 0, max: 1000, bad: "badSlots" },
  fewest: { min: 1, max: 1000, bad: "badSlots" },
  margin: { min: 0, max: 1_048_576, bad: "badMegabytes" },
  ownLimit: { min: 1, max: 1_048_576, bad: "badOwnLimit", none: true },
};

/** One machine's slot settings: the defaults, with what the file changed for it. */
export const machineSlots = (read: Pick<Read, "machines">, machine: string): MachineSlots => ({ ...MACHINE_SLOTS(), ...read.machines[machine] });

/** One machine setting as typed, or why it is not one. */
export function parseSlot(key: keyof MachineSlots, text: string): { value: number | null } | { reason: Line } {
  const r = SLOT_RANGES[key];
  const t = text.trim();
  if (t === "" && r.none) return { value: null };
  const n = Number(t);
  return /^\d+$/.test(t) && n >= r.min && n <= r.max ? { value: n } : { reason: line(r.bad, { min: r.min, max: r.max }) };
}

/** The file's machine section, checked, or why it is not one. */
function machinesFromFile(raw: unknown): { machines: Record<string, Partial<MachineSlots>> } | { reason: Line } {
  if (raw === undefined) return { machines: {} };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { reason: line("badSettingKind") };
  const machines: Record<string, Partial<MachineSlots>> = {};
  for (const [machine, set] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof set !== "object" || set === null || Array.isArray(set)) return { reason: line("badSettingKind") };
    const own: Partial<MachineSlots> = {};
    for (const [key, value] of Object.entries(set as Record<string, unknown>)) {
      if (!Object.hasOwn(SLOT_RANGES, key)) return { reason: line("unknownSetting") };
      const k = key as keyof MachineSlots;
      if (value !== null && typeof value !== "number") return { reason: line("badSettingKind") };
      const parsed = parseSlot(k, value === null ? "" : String(value));
      if ("reason" in parsed) return { reason: parsed.reason };
      (own as Record<string, number | null>)[k] = parsed.value;
    }
    machines[machine] = own;
  }
  return { machines };
}

const fingerprint = (bytes: Buffer | null) => bytes === null ? "none" : createHash("sha256").update(bytes).digest("hex").slice(0, 16);

/** The keys of the agent section in the settings file. */
const AGENT_KEYS = ["presets", "household", "householdMachine", "people", "logins", "prices"];

/** The settings as they are now: the defaults, with what the file changed. */
export function readSettings(file: string): Read {
  // The file is the Hub home's own: one behind a link, a dangling one included, is neither read nor written over.
  const at = linkFree(dirname(file), file, "file");
  if (at === "refused") return { settings: unreadableSettings(), agents: DEFAULT_AGENTS(), version: fingerprint(null), copy: false, problem: line("settingsFileLink"), machines: {}, plugins: [], text: "{}" };
  const bytes = at === "ok" ? readFileSync(file) : null;
  return { machines: {}, plugins: [], ...parsed(bytes), text: bytes?.toString("utf8") ?? "{}" };
}

function parsed(bytes: Buffer | null): Omit<Read, "text" | "machines" | "plugins"> & Partial<Pick<Read, "machines" | "plugins">> {
  const settings = DEFAULTS();
  const agents = DEFAULT_AGENTS();
  const version = fingerprint(bytes);
  if (bytes === null) return { settings, agents, version, copy: false };
  let raw: unknown;
  // The parser's own message never reaches a page: the reason is a catalog line (X18).
  try { raw = JSON.parse(bytes.toString("utf8")); } catch {
    return { settings: unreadableSettings(), agents, version, copy: false, problem: line("badSettingsFile", { reason: line("badSettingsText") }) };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { settings: unreadableSettings(), agents, version, copy: false, problem: line("badSettingsFile", { reason: line("badSettingsShape") }) };
  }
  const changed: Partial<Record<string, unknown>> = { ...(raw as Record<string, unknown>) };
  const copy = changed.copy === true;
  delete changed.copy;
  // Retired permission: old files stay readable without authorizing any action (X08 IH17).
  delete changed.network;
  // Moving a chat is not built, so its permission is no setting: the Board shows only what is true (X19). A file that
  // holds it stays readable.
  delete changed.movedChats;
  // No choice of a household's: the Hub reads the ChatGPT windows at its own pace (LG27) and Grafana answers only on
  // the main machine's Tailscale address (GF02). A file that holds either stays readable.
  delete changed.chatgptReading;
  delete changed.grafanaAddress;
  const { whileWorking, detail, afterAnswer } = changed;
  delete changed.whileWorking;
  changed.detail = detailNow(whileWorking, detail);
  changed.afterAnswer = afterNow(whileWorking, detail, afterAnswer);
  const bad = (reason: Line): Omit<Read, "text" | "machines" | "plugins"> => ({ settings: unreadableSettings(), agents: DEFAULT_AGENTS(), version, copy, problem: line("badSettingsFile", { reason }) });
  // Each machine's own settings, in a section of their own (SL10).
  const machines = machinesFromFile(changed.machines);
  delete changed.machines;
  if ("reason" in machines) return bad(line("settingProblem", { setting: line("settingMachines"), reason: machines.reason }));
  const plugins = changed.plugins ?? [];
  delete changed.plugins;
  if (!Array.isArray(plugins) || !plugins.every((p) => typeof p === "string")) return bad(line("settingProblem", { setting: line("pluginsHeading"), reason: line("badSettingKind") }));
  const section: Record<string, unknown> = {};
  for (const key of AGENT_KEYS) if (Object.hasOwn(changed, key)) { section[key] = changed[key]; delete changed[key]; }
  const read = agentsFromFile(section);
  if ("reason" in read) return bad(read.reason);
  for (const [name, value] of Object.entries(changed)) {
    // Only the settings' own names: "constructor" or "toString" is an unknown setting, not a lookup into Object.
    const def = Object.hasOwn(SETTINGS, name) ? SETTINGS[name as SettingKey] : undefined;
    if (!def) return bad(line("unknownSetting"));
    const text = asText(name as SettingKey, value);
    const parsed = text === null ? { reason: line("badSettingKind") } : def.parse(text);
    if ("reason" in parsed) return bad(line("settingProblem", { setting: line(def.label), reason: parsed.reason }));
    (settings as unknown as Record<string, unknown>)[name] = parsed.value;
  }
  return { settings, agents: read.agents, version, copy, machines: machines.machines, plugins };
}

/**
 * A value from the file, as the text its setting parses, or null for a kind of value no setting takes. Its type is
 * checked before anything converts it, so an object or a list in the file is a settings problem, never a throw.
 */
function asText(key: SettingKey, value: unknown): string | null {
  if (key === "otherNames" && Array.isArray(value)) return value.every((v) => typeof v === "string") ? value.join(",") : null;
  if (key === "repairWaits" && Array.isArray(value)) return value.every((v) => typeof v === "number") ? value.join(",") : null;
  if (value === null) return "";
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

export type Saved =
  | { ok: true; changed: SettingKey[]; version: string }
  | { ok: false; why: "stale" | "copy" | "bad"; line: Line };

/**
 * The one writer of the settings file. `typed` holds the text of each setting a person typed; `version` is the version
 * the page or the install read. Values differing from their defaults, the household time zone and what stays after the
 * reply go into the file.
 */
export function saveSettings(file: string, typed: Partial<Record<SettingKey, string>>, version: string): Saved {
  const now = readSettings(file);
  const refused = refusal(now, version);
  if (refused) return refused;
  const next: Settings = { ...now.settings };
  const changed: SettingKey[] = [];
  for (const key of SETTING_KEYS) {
    const text = typed[key];
    if (text === undefined) continue;
    const parsed = SETTINGS[key].parse(text);
    if ("reason" in parsed) return { ok: false, why: "bad", line: line("settingsBad", { setting: line(SETTINGS[key].label), reason: parsed.reason }) };
    if (JSON.stringify(parsed.value) !== JSON.stringify(now.settings[key])) changed.push(key);
    (next as unknown as Record<string, unknown>)[key] = parsed.value;
  }
  // A model is one recognizer's own, so another recognizer starts with its default.
  if (changed.includes("recognizer") && next.recognizerModel && !changed.includes("recognizerModel")) {
    next.recognizerModel = "";
    changed.push("recognizerModel");
  }
  if (!changed.length && Object.hasOwn(JSON.parse(now.text), "timeZone") && !olderProgress(now.text)) return { ok: true, changed, version: now.version };
  return { ok: true, changed, version: writeOut(file, now, next, now.agents, now.machines) };
}

/** Why a save made from `version` is refused, or null (BD46 BD47). */
function refusal(now: Read, version: string): Extract<Saved, { ok: false }> | null {
  // A save over a file that does not parse would write the defaults over everything a person set in it.
  if (now.problem) return { ok: false, why: "bad", line: line("settingsUnreadableSave") };
  if (now.copy) return { ok: false, why: "copy", line: line("settingsCopy") };
  if (now.version !== version) return { ok: false, why: "stale", line: line("settingsStale") };
  return null;
}

/**
 * Writes the file read as `was`: the household zone is explicit because machine defaults differ (IH12), and what stays
 * after the reply because a file without it is an older Hub's. Returns the new version.
 */
function writeOut(file: string, was: Read, settings: Settings, agents: Agents, machines: Read["machines"], plugins = was.plugins): string {
  const defaults = DEFAULTS();
  const out: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    // A setting held as a shape, such as compaction, goes into the file as the words it is typed as.
    const v = settings[key];
    if (key === "timeZone" || key === "afterAnswer" || JSON.stringify(v) !== JSON.stringify(defaults[key])) out[key] = v !== null && typeof v === "object" && !Array.isArray(v) ? (SETTINGS[key].text as (x: unknown) => string)(v) : v;
  }
  const start = DEFAULT_AGENTS();
  if (JSON.stringify(agents.presets) !== JSON.stringify(start.presets)) out.presets = agents.presets;
  if (agents.household !== start.household) out.household = agents.household;
  if (agents.householdMachine !== start.householdMachine) out.householdMachine = agents.householdMachine;
  if (Object.keys(agents.people).length) out.people = agents.people;
  if (agents.logins.length) out.logins = agents.logins;
  // The built-in price is the default: a file that changed or removed it says so, even with no price left.
  if (JSON.stringify(agents.prices) !== JSON.stringify(start.prices)) out.prices = agents.prices;
  const set = Object.entries(machines).filter(([, m]) => Object.keys(m).length);
  if (set.length) out.machines = Object.fromEntries(set);
  if (plugins.length) out.plugins = plugins;
  mkdirSync(dirname(file), { recursive: true });
  const bytes = Buffer.from(JSON.stringify(out, null, 2) + "\n");
  // Never through a link; a file that was not there when it was read is made new, so one put there since is not written over.
  writeInHome(homeAt(dirname(file)), file, bytes, { fresh: was.version === fingerprint(null) });
  return fingerprint(bytes);
}

/**
 * Holds the settings' one lock, kept in the store, while `save` reads, compares and writes: the Board's saves and an
 * approved question's take turns, across every process, so neither writes over what the other just wrote (AP19).
 */
export async function underSettingsLock<T>(sql: SQL, save: (tx: SQL) => Promise<T> | T): Promise<T> {
  return await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('imprnt-hub-settings'))`;
    return await save(tx);
  });
}

export type AgentsSaved = { ok: true; said: Line; version: string } | { ok: false; why: "stale" | "copy" | "bad"; line: Line };

/**
 * The same writer for the agent section: `change` makes the new agent settings from the current ones, or refuses. The
 * same refusals hold as for any other setting (BD46 BD47).
 */
export function saveAgents(file: string, version: string, change: (now: Agents) => { agents: Agents; said: Line } | { refused: Line }): AgentsSaved {
  const now = readSettings(file);
  const refused = refusal(now, version);
  if (refused) return refused;
  const next = change(now.agents);
  if ("refused" in next) return { ok: false, why: "bad", line: next.refused };
  for (const [id, person] of Object.entries(next.agents.people)) {
    const over = instructionOverflow(person.instructions ?? []);
    if (over && JSON.stringify(person.instructions) !== JSON.stringify(now.agents.people[id]?.instructions)) return { ok: false, why: "bad", line: line("instructionsOver", { over, limit: INSTRUCTION_CHARACTERS }) };
  }
  return { ok: true, said: next.said, version: writeOut(file, now, now.settings, next.agents, now.machines) };
}

/**
 * The same writer for one machine's slot settings (SL10 SL26 SL28): `typed` holds the text of each one a person typed,
 * with the same refusals as any other setting; `version` null is a press that names its one value, such as Use. Only
 * what differs from its default goes into the file.
 */
export function saveMachineSlots(file: string, version: string, machine: string, typed: Partial<Record<keyof MachineSlots, string>>): Saved {
  const now = readSettings(file);
  const refused = refusal(now, version);
  if (refused) return refused;
  const own: Partial<MachineSlots> = { ...now.machines[machine] };
  const defaults = MACHINE_SLOTS();
  let changed = false;
  for (const key of Object.keys(SLOT_RANGES) as (keyof MachineSlots)[]) {
    const text = typed[key];
    if (text === undefined) continue;
    const parsed = parseSlot(key, text);
    if ("reason" in parsed) return { ok: false, why: "bad", line: line("settingsBad", { setting: line(SLOT_LABELS[key]), reason: parsed.reason }) };
    if (parsed.value !== machineSlots(now, machine)[key]) changed = true;
    if (parsed.value === defaults[key]) delete own[key];
    else (own as Record<string, number | null>)[key] = parsed.value;
  }
  if (!changed) return { ok: true, changed: [], version: now.version };
  return { ok: true, changed: [], version: writeOut(file, now, now.settings, now.agents, { ...now.machines, [machine]: own }) };
}

/** The same writer for a plugin's switch, a press that names its one value (PG03). */
export function switchPlugin(file: string, id: string, on: boolean): Saved {
  const now = readSettings(file);
  const refused = refusal(now, now.version);
  if (refused) return refused;
  if (now.plugins.includes(id) === on) return { ok: true, changed: [], version: now.version };
  return { ok: true, changed: [], version: writeOut(file, now, now.settings, now.agents, now.machines, on ? [...now.plugins, id].sort() : now.plugins.filter((p) => p !== id)) };
}

/** What a machine setting does, as the Board says it; a name that says it all has none. */
export const SLOT_ABOUTS: Partial<Record<keyof MachineSlots, LineKey>> = {
  maxWorking: "settingMaxWorkingAbout", spare: "settingSpareSlotsAbout", margin: "settingMarginAbout", ownLimit: "settingOwnLimitAbout",
};

/** Each machine setting's name, as the Board shows it. */
export const SLOT_LABELS: Record<keyof MachineSlots, LineKey> = {
  maxWorking: "settingMaxWorking", spare: "settingSpareSlots", fewest: "settingFewestSlots", margin: "settingMargin", ownLimit: "settingOwnLimit",
};

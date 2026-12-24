import { seesImages } from "../../engines/presets.ts";
import type { SettingKey, WholeBad } from "../../settings/settings.ts";
import type { LineKey } from "../../text/catalog.ts";
import type { SettingsView } from "./view.ts";

// What a setting's control offers, and when its row applies. One rule for every number (BD43): how much or how long is
// a menu of usual values with Custom last, how many is a field with a stepper, and a port is a plain field.

/** The usual values of each amount, its default among them. Any other value in range may be typed. */
export const OFFERS: Partial<Record<SettingKey, readonly number[]>> = {
  harvestLimit: [15, 30, 45, 60, 120, 180], harvestSilence: [2, 5, 10, 15, 30], harvestBehind: [1, 2, 3, 7, 14],
  editPace: [5, 10, 15, 30, 60], idleTime: [1, 2, 5, 10, 15],
  chatHistoryDays: [30, 60, 90, 180, 365], historyHours: [6, 12, 24, 48, 72, 168], historySize: [2, 5, 10, 20, 30],
  suggestShare: [30, 40, 50, 60, 70, 80, 90], deletePreviewTime: [15, 30, 60, 120, 360, 1440],
  deleteAfter: [0, 7, 30, 90, 180, 365], pieceLength: [0, 30, 60, 120, 300], retryWait: [1, 5, 10, 15, 30], retryWindow: [1, 6, 12, 24, 48, 72],
  fileWait: [15, 30, 60, 120, 300], fastRead: [1, 2, 5, 10], recentFor: [5, 15, 30, 60], slowRead: [5, 10, 15, 30, 60],
  channelRead: [15, 30, 60, 300], retryStart: [10, 30, 60, 120], retryMost: [5, 15, 30, 60],
  lookAgainEvery: [5, 10, 30, 60], messageLength: [5_000, 10_000, 20_000, 50_000, 100_000],
  mailLook: [1, 5, 10, 15, 30, 60], mailUntold: [30, 60, 120, 240, 480, 1440], mailAway: [15, 30, 60, 120, 360], mailText: [5_000, 10_000, 20_000, 50_000],
  failedHelperDays: [1, 3, 7, 14, 30], quietLine: [2, 5, 10, 15, 30], longAttemptLine: [15, 30, 60, 120], checkpoint: [5, 10, 15, 30, 60],
  seatKeep: [1, 6, 12, 24, 48, 168],
  spendPeriod: [1, 7, 14, 30, 90], repairWaits: [1, 5, 10, 15, 30, 60, 120], stallTime: [10, 15, 30, 60, 120], commandLimit: [30, 60, 120, 240, 480],
  connectionWait: [1, 5, 10, 15, 30], syncInterval: [5, 15, 30, 60, 360], noticeAfter: [15, 30, 60, 360, 1440], longestRun: [10, 15, 30, 60],
  providerRetry: [1, 5, 10, 15, 30], loginLinkLife: [5, 10, 15, 30, 60], creditRetry: [10, 30, 60, 180, 360],
  checkEvery: [15, 30, 60, 180, 360], freshCheckAfter: [5, 10, 30, 60], joinKeyLife: [5, 15, 30, 60], goneAfter: [3, 7, 14, 30],
  diskNeeded: [1, 2, 5, 10, 20], chartHistory: [1, 2, 3, 5, 10], grafanaMemory: [256, 384, 512, 768], grafanaFrontMemory: [16, 32, 64],
};

/** The usual values of the other durations: a chat's own harvest limit, Backup's, a person's late limits, a machine's resend. */
export const CHAT_HARVEST_LIMIT = [30, 45, 60, 120, 180, 240, 360, 480] as const;
export const BACKUP_OFFERS: Partial<Record<SettingKey, readonly number[]>> = {
  backupFirstRetry: [5, 15, 30, 60], backupLongestRetry: [60, 120, 240, 480, 1440], backupCheckPeriod: [1, 3, 7, 14, 30], backupWarningTime: [24, 36, 48, 72, 168],
};
export const LATE_OFFERS = [15, 30, 60, 120, 300, 600, 1800] as const;
export const RESEND_OFFERS = [10, 30, 60, 120, 300, 600] as const;

/** Offers as an API input holds them. */
export const suggested = (offers: readonly number[]) => offers.map((n) => ({ value: String(n) }));

/** An offered zero that means something else than none of its unit. */
export const ZERO: Partial<Record<SettingKey, LineKey>> = { deleteAfter: "keepForGood", pieceLength: "pieceWhole" };

/** What a number measures, for a program that words it by its system, such as 60 minutes as 1 hour. */
export type Measure = "seconds" | "minutes" | "hours" | "days" | "years" | "percent";
export const MEASURES: Partial<Record<WholeBad, Measure>> = {
  badSeconds: "seconds", badMinutes: "minutes", badHours: "hours", badDays: "days", badYears: "years", badPercent: "percent",
};

/** Compaction's ways, each with the one number it takes: its unit, what a pick of it starts with, and its usual values (CH49). */
export const COMPACTION_MODES: { mode: string; label: LineKey; amount?: { label: LineKey; unit: LineKey; measure?: Measure; min: number; max?: number; start: number; offers: readonly number[] } }[] = [
  { mode: "off", label: "compactionModeOff" },
  { mode: "share", label: "compactionModeShare", amount: { label: "compactionShare", unit: "unitPercent", measure: "percent", min: 1, max: 100, start: 80, offers: [50, 60, 70, 80, 90] } },
  { mode: "size", label: "compactionModeSize", amount: { label: "compactionSize", unit: "unitTokens", min: 1000, start: 200_000, offers: [50_000, 100_000, 150_000, 200_000, 300_000, 500_000] } },
  { mode: "quiet", label: "compactionModeQuiet", amount: { label: "compactionQuiet", unit: "unitMinutes", measure: "minutes", min: 1, max: 100_000, start: 120, offers: [15, 30, 60, 120, 240, 480, 1440] } },
];

/** A row that does nothing under another setting's value, and the values it does something under. */
export const WHEN: Partial<Record<SettingKey, { input: SettingKey; values: readonly string[] }>> = {
  chatHistoryDays: { input: "oldHistory", values: ["on"] },
  recognizerModel: { input: "recognizer", values: ["deepgram"] },
  pieceLength: { input: "recognizer", values: ["parakeet", "deepgram"] },
};

/** The image reader works only for a chat whose own preset cannot see images (VN20), so with none of those it is no question. */
export const asked = (key: SettingKey, v: SettingsView): boolean => key !== "imageReader" || v.agents.presets.some((p) => !seesImages(p));

/** The waits before each new attempt, at least the second's and the third's; the last one holds for any later attempt. */
export function waitParts(stored: string): { name: string; attempt: number; last: boolean; value: string }[] {
  const waits = stored.split(",").map((x) => x.trim());
  const n = Math.max(2, waits.length);
  return Array.from({ length: n }, (_, i) => ({ name: `repairWaits-${i + 1}`, attempt: i + 2, last: i === n - 1, value: waits[i] ?? waits.at(-1)! }));
}

/** Why the picked recogniser cannot transcribe now, and what happens to voice messages meanwhile (VN04 VN23). */
export function voiceNote(v: SettingsView): { line: LineKey; key: boolean } | undefined {
  if (!v.voice) return undefined;
  if (v.settings.recognizer === "deepgram" && !v.voice.key) return { line: v.voice.parakeet ? "voiceNoKeyParakeet" : "voiceNoKeyWaits", key: true };
  if (v.settings.recognizer === "parakeet" && !v.voice.parakeet) return { line: "voiceNoParakeet", key: false };
  return undefined;
}

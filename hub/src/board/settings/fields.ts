import { presetId, presetName, seesImages, type Agents } from "../../engines/presets.ts";
import { compactionText, DEFAULTS, SETTING_KEYS, SETTINGS, valueKind, type SettingKey, type Settings, type WholeBad } from "../../settings/settings.ts";
import { line, type LineKey } from "../../text/catalog.ts";
import { imageReader } from "../../voice/images.ts";
import { esc, t, type Page } from "../html.ts";
import { ln } from "../api/parts.ts";
import { CHOICE_NAMES } from "../pages.ts";
import type { SettingsView, Tab } from "./view.ts";

// The household's settings as Settings draws them: one row per setting with its name, its control and what it does in
// plain words (BD43). Chats, Household and Advanced each draw their settings as one form posting /settings, which saves
// only the keys it posts. Controls whose shape differs from the stored text (a switch, compaction, keeping files,
// repair waits) post parts that `composeTyped` joins back into the text the registry parses, so the page needs no script.

export const shownValue = (key: SettingKey, settings: Settings) => (SETTINGS[key].text as (v: unknown) => string)(settings[key]);
export const defaultText = (key: SettingKey) => shownValue(key, DEFAULTS());

/** A group of rows: its anchor, its heading, and its settings. */
export interface SettingsGroup { id: string; label: LineKey; about?: LineKey; keys: SettingKey[] }

// The household's defaults of what a chat's own Settings sets come first, under the sections and names that chat's
// Settings gives them: Agent (its preset, drawn apart as it saves with the presets), Activity, Vault and Progress in chat.
export const CHATS_GROUPS: SettingsGroup[] = [
  { id: "activity", label: "chatKeptHeading", keys: ["keptRunningGeneral", "keptRunning"] },
  { id: "harvest", label: "macSectionVault", keys: ["harvestMode", "harvestTime", "harvestLimit", "harvestSilence", "harvestBehind"] },
  { id: "card", label: "macSectionStatusInChat", keys: ["whileWorking", "afterAnswer", "detail"] },
  { id: "history", label: "chatsGroupHistory", keys: ["compaction", "oldHistory", "chatHistoryDays"] },
  { id: "voice", label: "settingsGroupVoice", keys: ["recognizer", "imageReader", "deleteAfter"] },
];

export const HOUSEHOLD_GROUPS: SettingsGroup[] = [
  { id: "time", label: "householdGroupTime", keys: ["timeZone", "spendPeriod"] },
  { id: "permissions", label: "householdGroupRepairs", keys: ["ownPrograms", "stuckWork", "installSteps", "voiceNotes", "backups"] },
  { id: "housekeeping", label: "householdGroupHousekeeping", keys: ["ownMessages", "finishedHelpers", "overMemoryChats", "vaultSync"] },
  { id: "dashboards", label: "navDashboards", keys: ["grafanaAddress"] },
];

const ADVANCED: SettingsGroup[] = [
  { id: "checks", label: "advGroupChecks", keys: ["checkEvery", "freshCheckAfter", "logLevel"] },
  { id: "card", label: "macSectionStatusInChat", keys: ["editPace", "idleTime"] },
  { id: "history", label: "advGroupHistory", keys: ["historyHours", "historyMessages", "historySize", "suggestShare", "deletePreviewTime"] },
  { id: "voice", label: "advGroupVoice", keys: ["recognizerModel", "pieceLength", "retryWait", "retryWindow"] },
  { id: "reading", label: "settingsGroupReading", keys: ["fileWait", "fastRead", "recentFor", "slowRead", "channelRead", "retryStart", "retryMost", "triesBeforeTelling"] },
  { id: "cutoff", label: "settingsGroupCutOff", keys: ["carryOnInARow", "lookAgainEvery"] },
  { id: "providers", label: "advGroupProviders", keys: ["providerRetry", "failuresBeforeTelling", "loginLinkLife", "chatgptReading", "creditRetry"] },
  { id: "workers", label: "settingsGroupWorkers", keys: ["failedHelperDays", "quietLine", "longAttemptLine", "checkpoint", "seatKeep", "mostSeats"] },
  { id: "between", label: "settingsGroupBetweenChats", keys: ["hopLimit", "chainLimit", "messageLength"] },
  { id: "sync", label: "settingsGroupSync", keys: ["syncInterval", "noticeAfter", "longestRun", "sendTries"] },
  { id: "joining", label: "settingsGroupMachines", keys: ["joinKeyLife", "goneAfter", "diskNeeded"] },
  { id: "repair", label: "settingsGroupRepair", keys: ["repairTries", "repairWaits", "stallTime", "commandLimit", "repairsADay", "connectionWait"] },
  { id: "dashboards", label: "navDashboards", keys: ["dashboards", "grafanaPort", "chartHistory", "grafanaMemory", "grafanaFrontMemory"] },
];

/**
 * The household's default preset as the Chats tab offers it, under the name a chat's Settings gives its own (EN08): the
 * presets by name, and nothing chosen while none is the default. It saves with the presets, for new chats only.
 */
export function householdPreset(a: Agents): { value: string; choices: [string, string][] } {
  const choices = a.presets.map((p): [string, string] => [presetId(p), presetName(p)]);
  const value = choices.some(([id]) => id === a.household) ? a.household! : "";
  return { value, choices: value ? choices : [["", line("settingsNone")], ...choices] };
}

/**
 * Tuning a household never needs to touch but may: waits, retries, timeouts, intervals, limits, memory and the log
 * level. Every section may hold some; they show only with Show advanced settings. The rest is what a person changes.
 */
export const ADVANCED_SETTINGS = new Set<SettingKey>([
  "harvestSilence", "harvestBehind", "editPace", "idleTime",
  "historyHours", "historyMessages", "historySize", "suggestShare", "deletePreviewTime",
  "recognizerModel", "pieceLength", "retryWait", "retryWindow",
  "fileWait", "fastRead", "recentFor", "slowRead", "channelRead", "retryStart", "retryMost", "triesBeforeTelling",
  "carryOnInARow", "lookAgainEvery", "hopLimit", "chainLimit", "messageLength",
  "failedHelperDays", "quietLine", "longAttemptLine", "checkpoint", "seatKeep", "mostSeats",
  "repairTries", "repairWaits", "stallTime", "commandLimit", "repairsADay", "connectionWait",
  "syncInterval", "noticeAfter", "longestRun", "sendTries",
  "providerRetry", "failuresBeforeTelling", "loginLinkLife", "chatgptReading", "creditRetry",
  "checkEvery", "freshCheckAfter", "logLevel", "joinKeyLife", "goneAfter", "diskNeeded",
  "grafanaAddress", "dashboards", "grafanaPort", "chartHistory", "grafanaMemory", "grafanaFrontMemory",
]);

/** The Advanced tab's groups: every Board setting no other tab draws lands under Other, so none is ever missing. */
export function advancedGroups(): SettingsGroup[] {
  const named = new Set([...CHATS_GROUPS, ...HOUSEHOLD_GROUPS, ...ADVANCED].flatMap((g) => g.keys));
  const other = SETTING_KEYS.filter((k) => SETTINGS[k].where === "board" && !named.has(k));
  return other.length ? [...ADVANCED, { id: "other", label: "settingsGroupOther", keys: other }] : ADVANCED;
}

/** The groups a form tab draws, by tab. */
export const formGroups = (tab: Tab): SettingsGroup[] => tab === "chats" ? CHATS_GROUPS : tab === "household" ? HOUSEHOLD_GROUPS : tab === "advanced" ? advancedGroups() : [];

/** The tab a setting is drawn on, for a save whose press named no tab. */
export const tabOfSetting = (key: SettingKey): Tab => (["chats", "household"] as const).find((tab) => formGroups(tab).some((g) => g.keys.includes(key))) ?? "advanced";

/** The word beside a whole number, from the refusal its setting names. */
export const UNITS: Partial<Record<WholeBad, LineKey>> = {
  badMinutes: "unitMinutes", badSeconds: "unitSeconds", badHours: "unitHours", badDays: "unitDays", badMessages: "unitMessages", badPercent: "unitPercent",
  badTries: "unitTries", badCopies: "unitCopies", badCharacters: "unitCharacters", badSeats: "unitSeats", badYears: "unitYears", badMegabytes: "unitMegabytes", badGigabytes: "unitGigabytes",
};

/** The name of each word a closed setting takes, as a person reads it. The status card's choices are named as on a chat's page. */
const CHOICE_LINES: Record<string, LineKey> = {
  on: "switchOn", off: "switchOff", debug: "levelDebug", info: "levelInfo", warning: "levelWarning", error: "levelError",
  none: "recognizerNone", parakeet: "recognizerParakeet", deepgram: "recognizerDeepgram", "per-message": "keptPerMessage", kept: "keptKept",
  nightly: "buttonHarvestNightly", compact: "buttonHarvestCompact", never: "buttonHarvestNever",
};
export const choiceLine = (key: SettingKey, value: string): LineKey | undefined =>
  (key === "whileWorking" || key === "afterAnswer" || key === "detail" ? CHOICE_NAMES : CHOICE_LINES)[value];

/** Settings that are a permission, drawn as a switch that says its state in words. */
export const SWITCHES = new Set<SettingKey>(["ownPrograms", "stuckWork", "ownMessages", "installSteps", "voiceNotes", "backups", "overMemoryChats", "finishedHelpers", "vaultSync", "oldHistory"]);

/** Every time zone the runtime knows, grouped by region for the zone's select. */
export const ZONES: readonly string[] = (() => { try { return Intl.supportedValuesOf("timeZone"); } catch { return []; } })();

/** Compaction's four ways, each with the one number it takes (CH49). */
const COMPACTION_MODES: [string, LineKey, LineKey | null, number][] = [
  ["size", "compactionModeSize", "unitTokens", 200_000], ["share", "compactionModeShare", "unitPercent", 80], ["quiet", "compactionModeQuiet", "unitMinutes", 120], ["off", "compactionModeOff", null, 0],
];

const typedAttrs = `autocomplete="off" autocapitalize="off" spellcheck="false"`;

/** A whole number with its unit beside it; new attributes sit before the name, as a refused draft puts its value last. */
export const numberInput = (page: Page, id: string, name: string, value: string | number, unit: LineKey | null, range: { min?: number; max?: number } = {}, extra = "") =>
  `<div class="with-unit"><input id="${id}" type="number" inputmode="numeric"${range.min === undefined ? "" : ` min="${range.min}"`}${range.max === undefined ? "" : ` max="${range.max}"`} step="1"${extra} name="${name}" value="${esc(value)}">${unit ? `<span class="unit">${t(page, unit)}</span>` : ""}</div>`;

/** A switch: a box, and after it an off of the same name, so an unticked box still posts off; the first value wins. */
export const switchControl = (page: Page, id: string, name: string, on: boolean, label: string, disabled = false) =>
  `<label class="switch"><input id="${id}" type="checkbox" role="switch" name="${name}" value="on"${on ? " checked" : ""}${disabled ? " disabled" : ""} aria-label="${label}">` +
  `<input type="hidden" name="${name}" value="off"><span class="sw-on">${t(page, "switchOn")}</span><span class="sw-off">${t(page, "switchOff")}</span></label>`;

/**
 * Each of the household's machines as a choice, by its name, the main one said to be it; a chosen ID that is no machine
 * now stays chosen, as it is, so a save keeps it.
 */
export function machineOptions(page: Page, v: SettingsView, chosen: string | undefined): string {
  const machines = v.machines ?? [];
  const known = machines.some((m) => m.machine === chosen);
  return machines.map((m, i) => `<option value="${esc(m.machine)}"${m.machine === chosen ? " selected" : ""}>${i === 0 ? t(page, "personMachineMainNamed", { machine: m.name }) : esc(m.name)}</option>`).join("") +
    (chosen && !known ? `<option value="${esc(chosen)}" selected>${esc(chosen)}</option>` : "");
}

/** The image reader's choices as words: empty names the cheapest setup that sees images now (VN20), then each that does. */
export function imageReaderChoices(page: Page, a: Agents, s: Settings, value: string): [string, string][] {
  const cheapest = s.imageReader ? imageReader(a, { ...s, imageReader: null }) : imageReader(a, s);
  const now = cheapest && typeof cheapest !== "string" ? presetName(cheapest) : null;
  const readers = a.presets.filter(seesImages).map((p) => presetName(p));
  const options: [string, string][] = [["", now ? ln(page, "imageReaderCheapestNow", { setup: now }) : ln(page, "imageReaderCheapest")], ...readers.map((r): [string, string] => [r, r])];
  if (value && !readers.includes(value)) options.push([value, value]);
  return options;
}

/** A setting's control, by what its values are. */
function settingControl(page: Page, key: SettingKey, value: string, a: Agents, s: Settings): { control: string; group: boolean } {
  const label = t(page, SETTINGS[key].label);
  if (SWITCHES.has(key)) return { group: true, control: switchControl(page, key, key, value === "on", label) };
  if (key === "compaction") {
    const [mode = "off", number = ""] = value.split(" ");
    const known = COMPACTION_MODES.some(([m]) => m === mode);
    const options = COMPACTION_MODES.map(([m, l]) => `<option value="${m}"${m === mode ? " selected" : ""}>${t(page, l)}</option>`).join("") +
      (known ? "" : `<option value="${esc(mode)}" selected>${esc(value)}</option>`);
    const numbers = COMPACTION_MODES.filter(([, , unit]) => unit).map(([m, l, unit, example]) =>
      `<div class="sub" data-when="compaction-mode=${m}"><label for="compaction-${m}">${t(page, l)}</label>${numberInput(page, `compaction-${m}`, `compaction-${m}`, m === mode ? number : String(example), unit, { min: 1 })}</div>`).join("");
    return { group: false, control: `<select id="compaction" name="compaction-mode" data-mode>${options}</select>${numbers}` };
  }
  if (key === "deleteAfter") {
    const keep = value === "0" || value === "";
    return { group: true, control: `<div class="seg" role="radiogroup" aria-label="${label}"><label><input type="radio" name="deleteAfter-mode" value="keep"${keep ? " checked" : ""}>${t(page, "keepForGood")}</label>` +
      `<label><input type="radio" name="deleteAfter-mode" value="after"${keep ? "" : " checked"}>${t(page, "deleteAfterDays")}</label></div>` +
      `<div class="sub" data-when="deleteAfter-mode=after">${numberInput(page, "deleteAfter", "deleteAfter-days", keep ? "30" : value, "unitDays", { min: 1, max: 3650 })}</div>` };
  }
  if (key === "repairWaits") {
    const [first = "", second = ""] = value.split(",").map((x) => x.trim());
    return { group: true, control: `<div class="pair">${numberInput(page, "repairWaits", "repairWaits-1", first, "unitMinutes", { min: 1 }, ` aria-label="${t(page, "repairWaitFirst")}"`)}` +
      `${numberInput(page, "repairWaits-2", "repairWaits-2", second, "unitMinutes", { min: 1 }, ` aria-label="${t(page, "repairWaitThen")}"`)}</div>` };
  }
  if (key === "imageReader") {
    const options = imageReaderChoices(page, a, s, value);
    return { group: false, control: `<select id="imageReader" name="imageReader">${options.map(([v, l]) => `<option value="${esc(v)}"${v === value ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>` };
  }
  if (key === "timeZone") {
    const zones = ZONES.includes(value) || !value ? ZONES : [value, ...ZONES];
    const regions = new Map<string, string[]>();
    for (const z of zones) { const r = z.includes("/") ? z.split("/")[0]! : "UTC"; regions.set(r, [...(regions.get(r) ?? []), z]); }
    const groups = [...regions].map(([r, list]) => `<optgroup label="${esc(r)}">${list.map((z) => `<option value="${esc(z)}"${z === value ? " selected" : ""}>${esc(z)}</option>`).join("")}</optgroup>`).join("");
    return { group: false, control: `<select id="timeZone" name="timeZone">${groups}</select><button type="button" class="quiet js-only" data-zone>${t(page, "zoneUseBrowser")}</button>` };
  }
  const kind = valueKind(key);
  if (kind.kind === "whole") return { group: false, control: numberInput(page, key, key, value, UNITS[kind.bad] ?? null, { min: kind.min, max: kind.max }) };
  if (kind.kind === "choice") {
    const options: [string, string][] = kind.choices.map((c) => [c, choiceLine(key, c) ? t(page, choiceLine(key, c)!) : esc(c)]);
    // A value no choice names, typed and refused or read from the file, stays chosen so a save keeps it (BD46).
    if (value && !kind.choices.includes(value)) options.push([value, esc(value)]);
    // More than four choices, or long ones, read better as a select on a phone.
    if (options.length > 4) return { group: false, control: `<select id="${key}" name="${key}">${options.map(([v, l]) => `<option value="${esc(v)}"${v === value ? " selected" : ""}>${l}</option>`).join("")}</select>` };
    return { group: true, control: `<div class="seg" role="radiogroup" aria-label="${label}">${options.map(([v, l]) => `<label><input type="radio" name="${key}" value="${esc(v)}"${v === value ? " checked" : ""}>${l}</label>`).join("")}</div>` };
  }
  const type = key === "dashboards" ? `type="url" inputmode="url" ${typedAttrs} ` : key === "grafanaAddress" ? `inputmode="decimal" ${typedAttrs} ` : "";
  const empty = key === "recognizerModel" ? ` placeholder="${t(page, "settingEmptyDefault")}"` : "";
  return { group: false, control: `<input id="${key}" ${type}${empty ? `${empty.trim()} ` : ""}name="${key}" value="${esc(value)}">` };
}

/** The parts a composite control posts, joined into the text its setting parses; a form that posts the plain key keeps it. */
export function composeTyped(form: { get(name: string): unknown }, typed: Partial<Record<SettingKey, string>>): Partial<Record<SettingKey, string>> {
  const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? v.trim() : undefined; };
  const mode = text("compaction-mode");
  if (mode !== undefined && typed.compaction === undefined) typed.compaction = mode === "off" ? "off" : `${mode} ${text(`compaction-${mode}`) ?? ""}`.trim();
  const keep = text("deleteAfter-mode");
  if (keep !== undefined && typed.deleteAfter === undefined) typed.deleteAfter = keep === "keep" ? "0" : text("deleteAfter-days") ?? "";
  const first = text("repairWaits-1");
  if (first !== undefined && typed.repairWaits === undefined) typed.repairWaits = [first, text("repairWaits-2") ?? ""].filter(Boolean).join(", ");
  // A program saves one group of a tab and sends a switch only when it is on, as a Board form reads an absent switch
  // (BD68); the page's own form names no group and always sends each switch.
  const group = text("group");
  const tab = text("tab");
  const keys = group && tab ? formGroups(tab as Tab).find((g) => g.id === group)?.keys ?? [] : [];
  for (const key of keys) if (SWITCHES.has(key) && typed[key] === undefined) typed[key] = "off";
  return typed;
}

/** The Board's shorter help line of a setting, for one whose install description reads too long beside its control. */
const BOARD_HELP: Partial<Record<SettingKey, LineKey>> = {
  checkEvery: "helpCheckEvery", freshCheckAfter: "helpFreshCheckAfter", logLevel: "helpLogLevel", fileWait: "helpFileWait", fastRead: "helpFastRead",
  recentFor: "helpRecentFor", slowRead: "helpSlowRead", retryStart: "helpRetryStart", retryMost: "helpRetryMost", whileWorking: "helpWhileWorking",
  afterAnswer: "helpAfterAnswer", detail: "helpDetail", editPace: "helpEditPace", idleTime: "helpIdleTime", pieceLength: "helpPieceLength",
  retryWait: "helpRetryWait", channelRead: "helpChannelRead", deletePreviewTime: "helpDeletePreviewTime", providerRetry: "helpProviderRetry",
  loginLinkLife: "helpLoginLinkLife", chatgptReading: "helpChatgptReading", creditRetry: "helpCreditRetry", vaultSync: "helpVaultSync",
  harvestTime: "helpHarvestTime", harvestSilence: "helpHarvestSilence", harvestLimit: "helpHarvestLimit", spendPeriod: "helpSpendPeriod", finishedHelpers: "helpFinishedHelpers",
  keptRunningGeneral: "helpKeptRunningGeneral", keptRunning: "helpKeptRunning", overMemoryChats: "helpOverMemoryChats", ownPrograms: "helpOwnPrograms", stuckWork: "helpStuckWork",
  ownMessages: "helpOwnMessages", installSteps: "helpInstallSteps", oldHistory: "helpOldHistory", voiceNotes: "helpVoiceNotes", backups: "helpBackups",
  diskNeeded: "helpDiskNeeded", stallTime: "helpStallTime", commandLimit: "helpCommandLimit", connectionWait: "helpConnectionWait",
  chartHistory: "helpChartHistory", grafanaMemory: "helpGrafanaMemory", grafanaFrontMemory: "helpGrafanaFrontMemory",
  compaction: "helpCompaction", deleteAfter: "helpDeleteAfter", chatHistoryDays: "helpChatHistoryDays", recognizer: "helpRecognizer",
  historyHours: "helpHistoryHours", historyMessages: "helpHistoryMessages", historySize: "helpHistorySize", suggestShare: "helpSuggestShare", retryWindow: "helpRetryWindow", recognizerModel: "helpRecognizerModel", triesBeforeTelling: "helpTriesBeforeTelling", carryOnInARow: "helpCarryOnInARow", lookAgainEvery: "helpLookAgainEvery", failuresBeforeTelling: "helpFailuresBeforeTelling", failedHelperDays: "helpFailedHelperDays", quietLine: "helpQuietLine", longAttemptLine: "helpLongAttemptLine", checkpoint: "helpCheckpoint", seatKeep: "helpSeatKeep", hopLimit: "helpHopLimit", chainLimit: "helpChainLimit", messageLength: "helpMessageLength", syncInterval: "helpSyncInterval", noticeAfter: "helpNoticeAfter", longestRun: "helpLongestRun", sendTries: "helpSendTries", joinKeyLife: "helpJoinKeyLife", goneAfter: "helpGoneAfter", repairTries: "helpRepairTries", repairWaits: "helpRepairWaits", repairsADay: "helpRepairsADay", grafanaPort: "helpGrafanaPort", imageReader: "helpImageReader", dashboards: "helpDashboards",
};

/** The help line Settings shows for a setting: the Board's shorter one, or its own. */
export const settingHelp = (key: SettingKey): LineKey => BOARD_HELP[key] ?? SETTINGS[key].about;

/** A typed value as its control names it: a choice by its name, anything else as typed. */
const typedName = (page: Page, key: SettingKey, value: string) => choiceLine(key, value) ? t(page, choiceLine(key, value)!) : esc(value);

/** A default as the Advanced tab names it: a choice by its name, a number with its unit, nothing as not set. */
function defaultWords(page: Page, key: SettingKey): string {
  const d = defaultText(key);
  if (!d) return t(page, "settingsNone");
  const kind = valueKind(key);
  if (kind.kind === "whole" && UNITS[kind.bad]) return `${esc(d)} ${t(page, UNITS[kind.bad]!)}`;
  if (key === "repairWaits") return `${esc(d)} ${t(page, "unitMinutes")}`;
  return typedName(page, key, d);
}

/** The setting a refused save named: the first typed value that does not parse, as the save reads them, with why. */
export function refusedSetting(v: SettingsView): { key: SettingKey; reason: string } | undefined {
  if (!v.typed || v.current || v.stale || v.notice === undefined) return undefined;
  for (const key of SETTING_KEYS) {
    const typed = v.typed[key];
    if (typed === undefined) continue;
    const parsed = SETTINGS[key].parse(typed);
    if ("reason" in parsed) return { key, reason: parsed.reason };
  }
  return undefined;
}

/**
 * One setting as a row: its name and what it does on the left, its control on the right (stacked on a phone). A refused
 * save keeps what was typed in the control; Show current values puts the current value there and what was typed under
 * it (BD46 BD56). On Advanced the row says its default, and Changed when it differs.
 */
export function settingRow(page: Page, key: SettingKey, v: SettingsView, bad?: { key: SettingKey; reason: string }, advanced = false): { html: string; open: boolean; changed: boolean } {
  const def = SETTINGS[key];
  const now = shownValue(key, v.settings);
  const typed = v.typed?.[key];
  const inField = v.current || typed === undefined ? now : typed;
  const differs = typed !== undefined && typed !== now;
  const next = v.current && differs ? `<p class="hint typed">${t(page, "settingsTyped", { value: typedName(page, key, typed) })}</p>` : "";
  // An image reader named that is no setup, or one whose model does not see images, is shown as not valid (VN20).
  const reader = key === "imageReader" ? imageReader(v.agents, v.settings) : null;
  const invalid = typeof reader === "string" ? `<p class="hint typed">${t(page, "settingImageReaderInvalid", { why: reader })}</p>` : "";
  const noReader = key === "imageReader" && reader === null ? `<p class="hint">${t(page, "imageReaderNone")}</p>` : "";
  const built = settingControl(page, key, inField, v.agents, v.settings);
  const refused = bad?.key === key;
  const control = refused ? built.control.replace(`id="${key}"`, () => `id="${key}" aria-invalid="true"`) : built.control;
  const why = refused ? `<p class="hint bad">${esc(bad.reason)}</p>` : "";
  const name = t(page, def.label);
  const about = t(page, settingHelp(key));
  const label = built.group ? `<span class="srow-l">${name}</span>` : `<label class="srow-l" for="${key}">${name}</label>`;
  const changed = advanced && now !== defaultText(key);
  const meta = advanced ? `<p class="adv-meta"><span class="soft">${t(page, "settingDefaultIs", { value: defaultWords(page, key) })}</span>` +
    (changed ? `<span class="mark-changed">${t(page, "settingChanged")}</span><button type="button" class="lnk js-only" data-restore="${esc(defaultText(key))}" data-for="${key}">${t(page, "settingRestore")}</button>` : "") + `</p>` : "";
  // A field shown only while another holds a value (history kept live, only while old history moves) says so to the script.
  const when = key === "chatHistoryDays" ? ` data-when="oldHistory=on"` : "";
  return { open: differs || invalid !== "" || refused, changed,
    html: `<div class="srow" id="set-${key}"${when}><div class="srow-t">${label}<p class="hint">${about}</p>${meta}</div><div class="srow-c">${control}${why}${next}${invalid}${noReader}</div></div>` };
}

import { presetId, presetName, seesImages, type Agents } from "../../engines/presets.ts";
import { afterChoices, compactionText, DEFAULTS, SETTING_KEYS, SETTINGS, valueKind, type SettingKey, type Settings, type WholeBad } from "../../settings/settings.ts";
import { line, type LineKey } from "../../text/catalog.ts";
import { imageReader } from "../../voice/images.ts";
import { esc, t, type Page } from "../html.ts";
import { ln } from "../api/parts.ts";
import { CHOICE_NAMES } from "../pages.ts";
import { DEEPGRAM_MODELS } from "../../voice/recognizer.ts";
import { asked, COMPACTION_MODES, voiceNote, waitParts, WHEN } from "./amounts.ts";
import { unitFor, unitSpan } from "../units.ts";
import type { SettingsView, Tab } from "./view.ts";

// The household's settings as Settings draws them: one row per setting with its name, its control and what it does in
// plain words (BD43). Chats, Household and Advanced each draw their settings as one form posting /settings, which saves
// only the keys it posts. Controls whose shape differs from the stored text (a switch, compaction, keeping files,
// repair waits) post parts that `composeTyped` joins back into the text the registry parses, so the page needs no script.

export const shownValue = (key: SettingKey, settings: Settings) => (SETTINGS[key].text as (v: unknown) => string)(settings[key]);
export const defaultText = (key: SettingKey) => shownValue(key, DEFAULTS());

/** A group of rows: its anchor, its heading, and its settings. */
export interface SettingsGroup { id: string; label: LineKey; about?: LineKey; /** A chat can set its own on its page, which its introduction says. */ own?: true; keys: SettingKey[] }

// Household settings in its two parts, by subject, each section holding what a person changes and, after it, its advanced tuning
// (ADVANCED_SETTINGS), which shows only when asked for. The household's defaults of what a chat's own Settings sets come
// first, under the names that chat's Settings gives them: Default preset (drawn apart as it saves with the presets),
// Between messages, Notes and harvest, and Progress in chat. Sections of tuning alone follow those a person changes.
export const CHATS_GROUPS: SettingsGroup[] = [
  { id: "activity", own: true, label: "chatKeptHeading", about: "aboutActivity", keys: ["keptRunningGeneral", "keptRunning"] },
  { id: "harvest", own: true, label: "macSectionVault", about: "aboutHarvest", keys: ["harvestMode", "harvestTime", "harvestLimit", "harvestSilence", "harvestBehind"] },
  { id: "card", own: true, label: "macSectionStatusInChat", about: "aboutCard", keys: ["whileWorking", "afterAnswer", "detail", "editPace", "idleTime"] },
  { id: "history", label: "chatsGroupHistory", about: "aboutHistory", keys: ["compaction", "oldHistory", "chatHistoryDays", "historyHours", "historyMessages", "historySize", "suggestShare", "deletePreviewTime"] },
  { id: "voice", label: "settingsGroupVoice", about: "aboutVoice", keys: ["recognizer", "imageReader", "deleteAfter", "recognizerModel", "pieceLength", "retryWait", "retryWindow"] },
  { id: "reading", label: "settingsGroupReading", about: "aboutReading", keys: ["fileWait", "fastRead", "recentFor", "slowRead", "channelRead", "retryStart", "retryMost", "triesBeforeTelling"] },
  { id: "cutoff", label: "settingsGroupCutOff", about: "aboutCutOff", keys: ["carryOnInARow", "lookAgainEvery"] },
  { id: "between", label: "settingsGroupBetweenChats", about: "aboutBetween", keys: ["hopLimit", "chainLimit", "messageLength"] },
  { id: "mail", label: "settingsGroupMail", about: "aboutMail", keys: ["mailLook", "mailInbox", "mailAway", "mailText"] },
  { id: "workers", label: "settingsGroupWorkers", about: "aboutWorkers", keys: ["failedHelperDays", "quietLine", "longAttemptLine", "checkpoint", "seatKeep", "mostSeats"] },
];

const HOUSEHOLD: SettingsGroup[] = [
  { id: "time", label: "householdGroupTime", keys: ["timeZone", "spendPeriod"] },
  { id: "permissions", label: "householdGroupRepairs", about: "aboutRepairs", keys: ["ownPrograms", "stuckWork", "installSteps", "voiceNotes", "backups", "repairTries", "repairWaits", "stallTime", "commandLimit", "repairsADay", "connectionWait"] },
  { id: "housekeeping", label: "householdGroupHousekeeping", about: "aboutHousekeeping", keys: ["ownMessages", "finishedHelpers", "overMemoryChats", "vaultSync"] },
  { id: "sync", label: "settingsGroupSync", about: "aboutSync", keys: ["syncInterval", "noticeAfter", "longestRun", "sendTries"] },
  { id: "providers", label: "advGroupProviders", about: "aboutProviders", keys: ["providerRetry", "failuresBeforeTelling", "loginLinkLife", "creditRetry"] },
  { id: "checks", label: "advGroupChecks", about: "aboutChecks", keys: ["checkEvery", "freshCheckAfter", "logLevel"] },
  { id: "joining", label: "settingsGroupMachines", about: "aboutMachines", keys: ["joinKeyLife", "goneAfter", "diskNeeded"] },
  { id: "dashboards", label: "settingsGroupCharts", about: "aboutCharts", keys: ["dashboards", "grafanaPort", "chartHistory", "grafanaMemory", "grafanaFrontMemory"] },
];

/** The Household tab's groups: every Board setting no section names lands under Other, so none is ever missing. */
export function householdGroups(): SettingsGroup[] {
  const named = new Set([...CHATS_GROUPS, ...HOUSEHOLD].flatMap((g) => g.keys));
  const other = SETTING_KEYS.filter((k) => SETTINGS[k].where === "board" && !named.has(k));
  return other.length ? [...HOUSEHOLD, { id: "other", label: "settingsGroupOther", keys: other }] : HOUSEHOLD;
}

/** The groups a form tab draws, by tab. */
export const formGroups = (tab: Tab): SettingsGroup[] => tab === "chats" ? CHATS_GROUPS : tab === "household" ? householdGroups() : [];

/**
 * The household's default preset as the Chats tab offers it, under the name a chat's Settings gives its own (EN08): the
 * presets by name, and nothing chosen while none is the default. It saves with the presets, moving the chats that follow it (EN37).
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
  "carryOnInARow", "lookAgainEvery", "hopLimit", "chainLimit", "messageLength", "mailLook", "mailInbox", "mailAway", "mailText",
  "failedHelperDays", "quietLine", "longAttemptLine", "checkpoint", "seatKeep", "mostSeats",
  "repairTries", "repairWaits", "stallTime", "commandLimit", "repairsADay", "connectionWait",
  "syncInterval", "noticeAfter", "longestRun", "sendTries",
  "providerRetry", "failuresBeforeTelling", "loginLinkLife", "creditRetry",
  "checkEvery", "freshCheckAfter", "logLevel", "joinKeyLife", "goneAfter", "diskNeeded",
  "dashboards", "grafanaPort", "chartHistory", "grafanaMemory", "grafanaFrontMemory",
]);

/**
 * The settings the Hub settles well by itself: its own timers and limits, and a few switches. The app shows them only
 * with Show fine-tuning settings, after a section's advanced ones.
 */
export const FINE_SETTINGS = new Set<SettingKey>([
  "harvestSilence", "editPace", "idleTime", "chatHistoryDays", "historyMessages", "historySize", "suggestShare", "deletePreviewTime", "pieceLength",
  "retryWait", "retryWindow", "fastRead", "recentFor", "slowRead", "channelRead", "retryStart", "retryMost", "triesBeforeTelling", "lookAgainEvery",
  "messageLength", "mailText", "seatKeep", "voiceNotes", "repairWaits", "repairsADay", "connectionWait", "ownMessages", "overMemoryChats", "syncInterval",
  "longestRun", "sendTries", "providerRetry", "loginLinkLife", "creditRetry", "checkEvery", "freshCheckAfter", "joinKeyLife", "goneAfter",
  "grafanaPort", "grafanaMemory", "grafanaFrontMemory",
]);

/** The settings whose name alone is misread, whose help the app shows under it and not only as a tooltip. */
export const EXPLAINED_SETTINGS = new Set<SettingKey>([
  "keptRunningGeneral", "keptRunning", "oldHistory", "historyHours", "imageReader", "deleteAfter", "hopLimit", "ownPrograms", "stuckWork",
  "installSteps", "overMemoryChats",
]);

/** The word beside a whole number, from the refusal its setting names. */
const UNITS: Partial<Record<WholeBad, LineKey>> = {
  badMinutes: "unitMinutes", badSeconds: "unitSeconds", badHours: "unitHours", badDays: "unitDays", badMessages: "unitMessages", badPercent: "unitPercent",
  badTries: "unitTries", badCopies: "unitCopies", badCharacters: "unitCharacters", badSeats: "unitSeats", badYears: "unitYears", badMegabytes: "unitMegabytes", badGigabytes: "unitGigabytes",
};

/** The word beside a setting's whole number: its own where the number counts something else than its kind's name. */
const COUNTS: Partial<Record<SettingKey, LineKey>> = { carryOnInARow: "unitTimes", repairsADay: "unitTimes", failuresBeforeTelling: "unitFailures" };
export const unitKey = (key: SettingKey, bad: WholeBad): LineKey | undefined => COUNTS[key] ?? UNITS[bad];

/** The name of each word a closed setting takes, as a person reads it. The status card's choices are named as on a chat's page. */
const CHOICE_LINES: Record<string, LineKey> = {
  on: "switchOn", off: "switchOff", debug: "levelDebug", info: "levelInfo", warning: "levelWarning", error: "levelError",
  none: "recognizerNone", parakeet: "recognizerParakeet", deepgram: "recognizerDeepgram", "per-message": "keptPerMessage", kept: "keptKept",
  nightly: "buttonHarvestNightly", compact: "buttonHarvestCompact", never: "buttonHarvestNever",
};
export const choiceLine = (key: SettingKey, value: string): LineKey | undefined =>
  (key === "whileWorking" || key === "afterAnswer" || key === "detail" ? CHOICE_NAMES : CHOICE_LINES)[value];

/** The values offered for a closed setting whose value is `now`: what stays after the reply names a level only where it is held. */
export const choicesOffered = (key: SettingKey, choices: readonly string[], now: string): readonly string[] => key === "afterAnswer" ? afterChoices(now) : choices;

/** Settings that are a permission, drawn as a switch that says its state in words. */
export const SWITCHES = new Set<SettingKey>(["ownPrograms", "stuckWork", "ownMessages", "installSteps", "voiceNotes", "backups", "overMemoryChats", "finishedHelpers", "vaultSync", "oldHistory"]);

/** Every time zone the runtime knows, grouped by region for the zone's select. */
export const ZONES: readonly string[] = (() => { try { return Intl.supportedValuesOf("timeZone"); } catch { return []; } })();

const typedAttrs = `autocomplete="off" autocapitalize="off" spellcheck="false"`;

/** A whole number with its unit beside it; new attributes sit before the name, as a refused draft puts its value last. */
export const numberInput = (page: Page, id: string, name: string, value: string | number, unit: LineKey | null, range: { min?: number; max?: number } = {}, extra = "") =>
  `<div class="with-unit"><input id="${id}" type="number" inputmode="numeric"${range.min === undefined ? "" : ` min="${range.min}"`}${range.max === undefined ? "" : ` max="${range.max}"`} step="1"${extra} name="${name}" value="${esc(value)}">${unit ? unitSpan(page, unit, value) : ""}</div>`;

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

/** What a typed setting offers, its empty value first as what the Hub then uses: the recognizer's models, and the address Dashboards opens. */
export function textOffers(page: Page, key: SettingKey, charts?: string): { value: string; label?: string }[] | undefined {
  if (key === "recognizerModel") return [{ value: "", label: ln(page, "recognizerModelDefault", { model: DEEPGRAM_MODELS[0]! }) }, ...DEEPGRAM_MODELS.map((value) => ({ value }))];
  if (key === "dashboards") return [{ value: "", label: charts ? ln(page, "dashboardsAutomaticNow", { address: charts }) : ln(page, "dashboardsAutomatic") }];
  return undefined;
}

/** A setting's control, by what its values are. */
function settingControl(page: Page, key: SettingKey, value: string, a: Agents, s: Settings, charts?: string): { control: string; group: boolean } {
  const label = t(page, SETTINGS[key].label);
  if (SWITCHES.has(key)) return { group: true, control: switchControl(page, key, key, value === "on", label) };
  if (key === "compaction") {
    const [mode = "off", number = ""] = value.split(" ");
    const known = COMPACTION_MODES.some((m) => m.mode === mode);
    const options = COMPACTION_MODES.map((m) => `<option value="${m.mode}"${m.mode === mode ? " selected" : ""}>${t(page, m.label)}</option>`).join("") +
      (known ? "" : `<option value="${esc(mode)}" selected>${esc(value)}</option>`);
    const numbers = COMPACTION_MODES.flatMap(({ mode: m, amount: a }) => a ? [
      `<div class="sub" data-when="compaction-mode=${m}"><label for="compaction-${m}">${t(page, a.label)}</label>${numberInput(page, `compaction-${m}`, `compaction-${m}`, m === mode ? number : a.start, a.unit, a)}</div>`] : []).join("");
    return { group: false, control: `<select id="compaction" name="compaction-mode" data-mode>${options}</select>${numbers}` };
  }
  if (key === "deleteAfter") {
    const keep = value === "0" || value === "";
    return { group: true, control: `<div class="seg" role="radiogroup" aria-label="${label}"><label><input type="radio" name="deleteAfter-mode" value="keep"${keep ? " checked" : ""}>${t(page, "keepForGood")}</label>` +
      `<label><input type="radio" name="deleteAfter-mode" value="after"${keep ? "" : " checked"}>${t(page, "deleteAfterDays")}</label></div>` +
      `<div class="sub" data-when="deleteAfter-mode=after">${numberInput(page, "deleteAfter", "deleteAfter-days", keep ? "30" : value, "unitDays", { min: 1, max: 3650 })}</div>` };
  }
  if (key === "repairWaits") {
    return { group: true, control: waitParts(value).map((w, i) => {
      const id = i ? w.name : key;
      return `<div class="sub"><label for="${id}">${t(page, w.last ? "repairWaitFrom" : "repairWaitBefore", { attempt: w.attempt })}</label>${numberInput(page, id, w.name, w.value, "unitMinutes", { min: 1, max: 10_080 })}</div>`;
    }).join("") };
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
  if (kind.kind === "whole") return { group: false, control: numberInput(page, key, key, value, unitKey(key, kind.bad) ?? null, { min: kind.min, max: kind.max }) };
  if (kind.kind === "choice") {
    const options: [string, string][] = choicesOffered(key, kind.choices, value).map((c) => [c, choiceLine(key, c) ? t(page, choiceLine(key, c)!) : esc(c)]);
    // A value no choice names, typed and refused or read from the file, stays chosen so a save keeps it (BD46).
    if (value && !kind.choices.includes(value)) options.push([value, esc(value)]);
    // More than four choices, or long ones, read better as a select on a phone.
    if (options.length > 4) return { group: false, control: `<select id="${key}" name="${key}">${options.map(([v, l]) => `<option value="${esc(v)}"${v === value ? " selected" : ""}>${l}</option>`).join("")}</select>` };
    return { group: true, control: `<div class="seg" role="radiogroup" aria-label="${label}">${options.map(([v, l]) => `<label><input type="radio" name="${key}" value="${esc(v)}"${v === value ? " checked" : ""}>${l}</label>`).join("")}</div>` };
  }
  if (key === "harvestTime") return { group: false, control: `<input id="${key}" name="${key}" type="time" value="${esc(value)}">` };
  const offers = textOffers(page, key, charts);
  const type = key === "dashboards" ? `type="url" inputmode="url" ${typedAttrs} ` : "";
  const [empty, ...rest] = offers ?? [];
  const list = rest.length ? `<datalist id="${key}-offers">${rest.map((o) => `<option value="${esc(o.value)}">`).join("")}</datalist>` : "";
  return { group: false, control: `<input id="${key}" ${type}${empty ? `placeholder="${esc(empty.label ?? "")}" ` : ""}${list ? `list="${key}-offers" ` : ""}name="${key}" value="${esc(value)}">${list}` };
}

/** The parts a composite control posts, joined into the text its setting parses; a form that posts the plain key keeps it. */
export function composeTyped(form: { get(name: string): unknown }, typed: Partial<Record<SettingKey, string>>): Partial<Record<SettingKey, string>> {
  const text = (name: string) => { const v = form.get(name); return typeof v === "string" ? v.trim() : undefined; };
  const mode = text("compaction-mode");
  if (mode !== undefined && typed.compaction === undefined) typed.compaction = mode === "off" ? "off" : `${mode} ${text(`compaction-${mode}`) ?? ""}`.trim();
  const keep = text("deleteAfter-mode");
  if (keep !== undefined && typed.deleteAfter === undefined) typed.deleteAfter = keep === "keep" ? "0" : text("deleteAfter-days") ?? "";
  if (text("repairWaits-1") !== undefined && typed.repairWaits === undefined) {
    const waits: string[] = [];
    for (let i = 1, wait = text("repairWaits-1"); wait !== undefined; wait = text(`repairWaits-${++i}`)) waits.push(wait);
    // The last wait holds for every later attempt, so a repeat of it says nothing more.
    while (waits.length > 1 && waits.at(-1) === waits.at(-2)) waits.pop();
    typed.repairWaits = waits.join(", ");
  }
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
  keptRunningGeneral: "helpKeptRunningGeneral", keptRunning: "helpKeptRunning", harvestTime: "helpHarvestTime", harvestLimit: "helpHarvestLimit",
  harvestSilence: "helpHarvestSilence", harvestBehind: "helpHarvestBehind", detail: "helpDetail", editPace: "helpEditPace", idleTime: "helpIdleTime",
  oldHistory: "helpOldHistory", chatHistoryDays: "helpChatHistoryDays", historyHours: "helpHistoryHours", historyMessages: "helpHistoryMessages",
  historySize: "helpHistorySize", suggestShare: "helpSuggestShare", deletePreviewTime: "helpDeletePreviewTime", deleteAfter: "helpDeleteAfter",
  recognizerModel: "helpRecognizerModel", pieceLength: "helpPieceLength", retryWait: "helpRetryWait", retryWindow: "helpRetryWindow",
  fileWait: "helpFileWait", fastRead: "helpFastRead", recentFor: "helpRecentFor", slowRead: "helpSlowRead", channelRead: "helpChannelRead",
  retryStart: "helpRetryStart", retryMost: "helpRetryMost", triesBeforeTelling: "helpTriesBeforeTelling", carryOnInARow: "helpCarryOnInARow",
  lookAgainEvery: "helpLookAgainEvery", hopLimit: "helpHopLimit", chainLimit: "helpChainLimit", messageLength: "helpMessageLength",
  imageReader: "helpImageReader", failedHelperDays: "helpFailedHelperDays", quietLine: "helpQuietLine", longAttemptLine: "helpLongAttemptLine", checkpoint: "helpCheckpoint",
  seatKeep: "helpSeatKeep", timeZone: "helpTimeZone", spendPeriod: "helpSpendPeriod", ownPrograms: "helpOwnPrograms", stuckWork: "helpStuckWork",
  installSteps: "helpInstallSteps", voiceNotes: "helpVoiceNotes", backups: "helpBackups", repairTries: "helpRepairTries",
  repairWaits: "helpRepairWaits", stallTime: "helpStallTime", commandLimit: "helpCommandLimit", repairsADay: "helpRepairsADay",
  connectionWait: "helpConnectionWait", ownMessages: "helpOwnMessages", finishedHelpers: "helpFinishedHelpers", overMemoryChats: "helpOverMemoryChats",
  vaultSync: "helpVaultSync", syncInterval: "helpSyncInterval", noticeAfter: "helpNoticeAfter", longestRun: "helpLongestRun",
  sendTries: "helpSendTries", providerRetry: "helpProviderRetry", failuresBeforeTelling: "helpFailuresBeforeTelling",
  loginLinkLife: "helpLoginLinkLife", creditRetry: "helpCreditRetry", checkEvery: "helpCheckEvery", freshCheckAfter: "helpFreshCheckAfter",
  logLevel: "helpLogLevel", joinKeyLife: "helpJoinKeyLife", goneAfter: "helpGoneAfter", diskNeeded: "helpDiskNeeded", dashboards: "helpDashboards",
  grafanaPort: "helpGrafanaPort", chartHistory: "helpChartHistory", grafanaMemory: "helpGrafanaMemory", grafanaFrontMemory: "helpGrafanaFrontMemory",
};

/** The settings whose name, choices and section's introduction say all there is, which show no help line. */
const NO_HELP = new Set<SettingKey>(["harvestMode", "whileWorking", "afterAnswer", "compaction", "recognizer", "mostSeats"]);

/** The help line Settings shows for a setting: none where its name says it, else the Board's shorter one, or its own. */
export const settingHelp = (key: SettingKey): LineKey | undefined => NO_HELP.has(key) ? undefined : BOARD_HELP[key] ?? SETTINGS[key].about;

/** A typed value as its control names it: a choice by its name, anything else as typed. */
const typedName = (page: Page, key: SettingKey, value: string) => choiceLine(key, value) ? t(page, choiceLine(key, value)!) : esc(value);

/** A default as the Advanced tab names it: a choice by its name, a number with its unit, nothing as not set. */
function defaultWords(page: Page, key: SettingKey): string {
  const d = defaultText(key);
  if (!d) return t(page, "settingsNone");
  const kind = valueKind(key);
  const unit = kind.kind === "whole" ? unitKey(key, kind.bad) : undefined;
  if (unit) return `${esc(d)} ${t(page, unitFor(unit, d))}`;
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
 * it (BD46 BD56). An advanced row says its default, and Changed when it differs; it shows only with Show advanced
 * settings, which a row a save refused or kept typed turns on.
 */
export function settingRow(page: Page, key: SettingKey, v: SettingsView, bad?: { key: SettingKey; reason: string }): { html: string; open: boolean; advanced: boolean } {
  const advanced = ADVANCED_SETTINGS.has(key);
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
  const built = settingControl(page, key, inField, v.agents, v.settings, v.charts);
  const refused = bad?.key === key;
  const control = refused ? built.control.replace(`id="${key}"`, () => `id="${key}" aria-invalid="true"`) : built.control;
  const why = refused ? `<p class="hint bad">${esc(bad.reason)}</p>` : "";
  const name = t(page, def.label);
  const help = settingHelp(key);
  const about = help ? `<p class="hint">${t(page, help)}</p>` : "";
  const label = built.group ? `<span class="srow-l">${name}</span>` : `<label class="srow-l" for="${key}">${name}</label>`;
  const changed = advanced && now !== defaultText(key);
  const meta = advanced ? `<p class="adv-meta"><span class="soft">${t(page, "settingDefaultIs", { value: defaultWords(page, key) })}</span>` +
    (changed ? `<span class="mark-changed">${t(page, "settingChanged")}</span><button type="button" class="lnk js-only" data-restore="${esc(defaultText(key))}" data-for="${key}">${t(page, "settingRestore")}</button>` : "") + `</p>` : "";
  const note = key === "recognizer" ? voiceNote(v) : undefined;
  const missing = note ? `<p class="hint bad">${t(page, note.line)}${note.key ? ` <a href="/settings/keys">${t(page, "voiceSetKey")}</a>` : ""}</p>` : "";
  // A row that does nothing under another setting's value says so to the script.
  const w = WHEN[key];
  const when = w ? ` data-when="${w.input}=${w.values.join("|")}"` : "";
  return { open: differs || invalid !== "" || refused, advanced,
    html: `<div class="srow${advanced ? " adv" : ""}" id="set-${key}"${when}><div class="srow-t">${label}${about}${meta}</div><div class="srow-c">${control}${missing}${why}${next}${invalid}${noReader}</div></div>` };
}

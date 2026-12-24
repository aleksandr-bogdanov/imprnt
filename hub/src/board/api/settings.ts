import { SETTING_KEYS, SETTINGS, valueKind, type SettingKey } from "../../settings/settings.ts";
import { secretTitle } from "../../secrets/list.ts";
import { line } from "../../text/catalog.ts";
import type { Page } from "../html.ts";
import { hiddenFields } from "../settings/agents.ts";
import { ADVANCED_SETTINGS, choiceLine, defaultText, EXPLAINED_SETTINGS, FINE_SETTINGS, formGroups, householdPreset, imageReaderChoices, settingHelp, shownValue, SWITCHES, textOffers, unitKey, ZONES } from "../settings/fields.ts";
import { asked, COMPACTION_MODES, MEASURES, OFFERS, suggested, voiceNote, waitParts, WHEN, ZERO } from "../settings/amounts.ts";
import { unitOf } from "../units.ts";
import type { SettingsView } from "../settings/view.ts";
import { link, ln, press } from "./parts.ts";
import type { Fact, Form, Input, SettingInput, SettingsTabView } from "./types.ts";

// Settings' Chats and Household tabs as data (BD43 BD47 BD68 BD69): the page's groups, each a form a program
// applies as each setting changes. A setting is sent as the text the settings file holds and the save parses, so a
// control the page splits in parts (compaction, keeping files) is one typed value here; the repair waits are an input each.

export type FormTab = SettingsTabView["tab"];
export const FORM_TABS: readonly FormTab[] = ["chats", "household"];


/** Where a program shows a setting and its help. */
const marks = (key: SettingKey) => ({ ...(ADVANCED_SETTINGS.has(key) ? { advanced: true as const } : {}), ...(FINE_SETTINGS.has(key) ? { fine: true as const } : {}),
  ...(EXPLAINED_SETTINGS.has(key) ? { explained: true as const } : {}) });

/** One setting as an input: its control by what its values are, its value and default as stored text, its help. */
function settingInput(page: Page, key: SettingKey, v: SettingsView): SettingInput {
  const now = shownValue(key, v.settings);
  const help = settingHelp(key);
  const note = key === "recognizer" ? voiceNote(v) : undefined;
  const base = { id: key, name: key, key, label: ln(page, SETTINGS[key].label), value: [now], default: defaultText(key), ...(help ? { help: ln(page, help) } : {}),
    ...marks(key), ...(WHEN[key] ? { when: { input: WHEN[key].input, values: [...WHEN[key].values] } } : {}),
    ...(note ? { note: { line: ln(page, note.line), ...(note.key ? { set: deepgramKey(page, v) } : {}) } } : {}) };
  if (SWITCHES.has(key)) return { ...base, kind: "switch", value: now === "on" ? ["on"] : [] };
  if (key === "imageReader") return { ...base, kind: "choice", choices: imageReaderChoices(page, v.agents, v.settings, now).map(([value, label]) => ({ value, label })) };
  if (key === "timeZone") return { ...base, kind: "choice", choices: (ZONES.includes(now) || !now ? ZONES : [now, ...ZONES]).map((z) => ({ value: z, label: z, ...(z.includes("/") ? { group: z.split("/")[0]! } : {}) })) };
  if (key === "harvestTime") return { ...base, kind: "time" };
  if (key === "compaction") return { ...base, kind: "modes", modes: compactionModes(page) };
  const kind = valueKind(key);
  if (kind.kind === "whole") return { ...base, kind: "number", ...(unitKey(key, kind.bad) ? unitOf(page, unitKey(key, kind.bad)!) : {}), ...(MEASURES[kind.bad] ? { measure: MEASURES[kind.bad]! } : {}), ...(OFFERS[key] ? { suggestions: offered(page, key) } : {}), ...(kind.min === undefined ? {} : { min: kind.min }), ...(kind.max === undefined ? {} : { max: kind.max }) };
  if (kind.kind === "choice") {
    const choices = kind.choices.map((c) => ({ value: c, label: choiceLine(key, c) ? ln(page, choiceLine(key, c)!) : c }));
    // A value no choice names, read from the file, stays chosen so a save keeps it (BD46).
    if (now && !kind.choices.includes(now)) choices.push({ value: now, label: now });
    return { ...base, kind: "choice", choices };
  }
  const suggestions = textOffers(page, key, v.charts);
  return { ...base, kind: "text", ...(suggestions ? { suggestions } : {}) };
}

const offered = (page: Page, key: SettingKey) => OFFERS[key]!.map((n) => ({ value: String(n), ...(n === 0 ? { label: ln(page, ZERO[key]!) } : {}) }));

/** The waits before each new attempt, an input each, which the save joins into the one setting (composeTyped). */
function waitInputs(page: Page, v: SettingsView): SettingInput[] {
  const key = "repairWaits";
  const now = waitParts(shownValue(key, v.settings));
  const was = waitParts(defaultText(key));
  return now.map((w, i) => ({
    id: w.name, name: w.name, key: w.name, label: ln(page, w.last ? "repairWaitFrom" : "repairWaitBefore", { attempt: w.attempt }), kind: "number", value: [w.value], default: (was[i] ?? was.at(-1)!).value,
    help: ln(page, settingHelp(key)!), ...marks(key), ...unitOf(page, "unitMinutes"), measure: "minutes", suggestions: offered(page, key), min: 1, max: 10_080,
  }));
}

/** Compaction's ways as an input's modes (CH49). */
export const compactionModes = (page: Page): NonNullable<Input["modes"]> => COMPACTION_MODES.map(({ mode, label, amount: a }) => ({
  value: mode, label: ln(page, label),
  ...(a ? { amount: { label: ln(page, a.label), ...unitOf(page, a.unit), ...(a.measure ? { measure: a.measure } : {}), min: a.min, ...(a.max ? { max: a.max } : {}), start: a.start, suggestions: suggested(a.offers) } } : {}),
}));

/** Deepgram's key as Sign-ins and keys sets it, on the row that misses it. */
const deepgramKey = (page: Page, v: SettingsView): Form => ({
  id: "set:keys/deepgram", title: secretTitle("keys/deepgram", v.agents),
  inputs: [{ id: "value", name: "value", label: ln(page, "secretValueLabel"), kind: "secret", value: [] }],
  submit: press("set", ln(page, "voiceSetKey"), "/secrets/set", { name: "keys/deepgram" }),
});

/** The input a refused setting is typed in: itself, or the first of its parts that does not parse. */
export function fieldOf(key: SettingKey | undefined, typed: string | undefined): string | undefined {
  if (key !== "repairWaits" || typed === undefined) return key;
  const parts = waitParts(typed);
  return (parts.find((w) => "reason" in SETTINGS.repairWaits.parse(w.value)) ?? parts[0]!).name;
}

/** The settings set at the install, shown with what they do and never changed here (X16). */
function install(page: Page, v: SettingsView): NonNullable<SettingsTabView["install"]> {
  const facts: Fact[] = SETTING_KEYS.filter((key) => SETTINGS[key].where === "file").map((key) => {
    const now = (SETTINGS[key].text as (x: unknown) => string)(v.settings[key]);
    return { id: key, label: ln(page, SETTINGS[key].label), value: now || ln(page, key === "address" ? "settingAddressDefault" : "settingsNone"), hint: ln(page, SETTINGS[key].about) };
  });
  return { title: ln(page, "householdGroupAbout"), about: ln(page, "settingsFileOnly"), facts };
}

/**
 * The Chats tab's Default preset section: the household's default preset, applied with the presets' own press, which moves the
 * chats that follow it and leaves the rest (EN37), and answered with this tab. It has no default of its own to go back to.
 */
function agentGroup(page: Page, v: SettingsView): SettingsTabView["groups"][number] {
  const { value, choices } = householdPreset(v.agents);
  return {
    id: "settings:chats:agent", title: ln(page, "settingsGroupPreset"), about: `${ln(page, "aboutPreset")} ${ln(page, "aboutChatsOwn")}`, apply: true, version: v.version,
    inputs: [{ id: "preset", name: "preset", label: ln(page, "settingsGroupPreset"), kind: "choice", value: [value], help: ln(page, "householdPresetAbout"), explained: true as const,
      choices: choices.map(([id, name]) => ({ value: id, label: name })) }],
    submit: press("save", ln(page, "saveBarSave"), "/presets/household", { ...hiddenFields(v), chats: "new", from: "chats" }),
  };
}

export function settingsTabView(page: Page, v: SettingsView, tab: FormTab): SettingsTabView {
  const groups = formGroups(tab).map((g) => ({
    // A group's id is unique across the three tabs, since a program shows them on one page.
    id: `settings:${tab}:${g.id}`, title: ln(page, g.label), ...(g.about ? { about: ln(page, g.about) + (g.own ? ` ${ln(page, "aboutChatsOwn")}` : "") } : {}), apply: true, version: v.version,
    inputs: g.keys.filter((key) => asked(key, v)).flatMap((key) => key === "repairWaits" ? waitInputs(page, v) : [settingInput(page, key, v)]),
    submit: press("save", ln(page, "saveBarSave"), "/settings", { tab, group: g.id, version: v.version }),
  }));
  const zone = Boolean(shownValue("zoneFolder" as SettingKey, v.settings));
  return {
    type: "settings", path: `/settings/${tab}`, title: ln(page, "tabHousehold"), zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true,
    tab, version: v.version, readOnly: v.copy, ...(v.copy ? { readOnlyLine: ln(page, "settingsCopyNote") } : {}),
    groups: tab === "chats" && v.agents.presets.length ? [agentGroup(page, v), ...groups] : groups,
    ...(tab === "household" ? {
      install: install(page, v),
      sharedNotes: { title: ln(page, "householdGroupSharedNotes"), line: ln(page, zone ? "sharedNotesRules" : "sharedNotesNotSet"),
        ...(zone ? { link: link("rules", ln(page, "sharedNotesEdit"), "/settings/household/shared-notes", true) } : {}) },
    } : {}),
  };
}

/** The line a save on one of these tabs answers with, as the page's toast words it: the settings it changed by name. */
export const savedLine = (v: SettingsView): string | undefined =>
  v.notice === line("settingsSaved") && v.changed ? (v.changed.length ? line("settingsSavedNamed", { settings: v.changed.map((k) => line(SETTINGS[k].label)).join(", ") }) : line("settingsSavedNothing")) : v.notice;

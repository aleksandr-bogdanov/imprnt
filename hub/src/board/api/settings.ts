import { SETTING_KEYS, SETTINGS, valueKind, type SettingKey } from "../../settings/settings.ts";
import { line } from "../../text/catalog.ts";
import type { Page } from "../html.ts";
import { hiddenFields } from "../settings/agents.ts";
import { ADVANCED_SETTINGS, choiceLine, defaultText, formGroups, householdPreset, imageReaderChoices, settingHelp, shownValue, SWITCHES, UNITS, ZONES } from "../settings/fields.ts";
import type { SettingsView } from "../settings/view.ts";
import { link, ln, press } from "./parts.ts";
import type { Fact, SettingInput, SettingsTabView } from "./types.ts";

// Settings' Chats and Household tabs as data (BD43 BD47 BD68 BD69): the page's groups, each a form a program
// applies as each setting changes. A setting is sent as the text the settings file holds and the save parses, so a
// control the page splits in parts (compaction, keeping files, repair waits) is one typed value here.

export type FormTab = SettingsTabView["tab"];
export const FORM_TABS: readonly FormTab[] = ["chats", "household"];

const TITLES = { chats: "settingsGroupChats", household: "tabHousehold" } as const;

/** One setting as an input: its control by what its values are, its value and default as stored text, its help. */
function settingInput(page: Page, key: SettingKey, v: SettingsView): SettingInput {
  const now = shownValue(key, v.settings);
  const help = settingHelp(key);
  const base = { id: key, name: key, key, label: ln(page, SETTINGS[key].label), value: [now], default: defaultText(key), ...(help ? { help: ln(page, help) } : {}),
    ...(ADVANCED_SETTINGS.has(key) ? { advanced: true as const } : {}) };
  if (SWITCHES.has(key)) return { ...base, kind: "switch", value: now === "on" ? ["on"] : [] };
  if (key === "imageReader") return { ...base, kind: "choice", choices: imageReaderChoices(page, v.agents, v.settings, now).map(([value, label]) => ({ value, label })) };
  if (key === "timeZone") return { ...base, kind: "choice", choices: (ZONES.includes(now) || !now ? ZONES : [now, ...ZONES]).map((z) => ({ value: z, label: z })) };
  if (key === "deleteAfter") return { ...base, kind: "number", unit: ln(page, "unitDays"), min: 0, max: 3650 };
  if (key === "repairWaits") return { ...base, kind: "text", unit: ln(page, "unitMinutes") };
  const kind = valueKind(key);
  if (kind.kind === "whole") return { ...base, kind: "number", ...(UNITS[kind.bad] ? { unit: ln(page, UNITS[kind.bad]!) } : {}), ...(kind.min === undefined ? {} : { min: kind.min }), ...(kind.max === undefined ? {} : { max: kind.max }) };
  if (kind.kind === "choice") {
    const choices = kind.choices.map((c) => ({ value: c, label: choiceLine(key, c) ? ln(page, choiceLine(key, c)!) : c }));
    // A value no choice names, read from the file, stays chosen so a save keeps it (BD46).
    if (now && !kind.choices.includes(now)) choices.push({ value: now, label: now });
    return { ...base, kind: "choice", choices };
  }
  return { ...base, kind: "text", ...(key === "recognizerModel" ? { placeholder: ln(page, "settingEmptyDefault") } : {}) };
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
 * The Chats tab's Agent section: the household's default preset, applied with the presets' own press, which moves the
 * chats that follow it and leaves the rest (EN37), and answered with this tab. It has no default of its own to go back to.
 */
function agentGroup(page: Page, v: SettingsView): SettingsTabView["groups"][number] {
  const { value, choices } = householdPreset(v.agents);
  return {
    id: "settings:chats:agent", title: ln(page, "macSectionAgent"), apply: true, version: v.version,
    inputs: [{ id: "preset", name: "preset", label: ln(page, "chatEngine"), kind: "choice", value: [value], help: ln(page, "householdPresetAbout"),
      choices: choices.map(([id, name]) => ({ value: id, label: name })) }],
    submit: press("save", ln(page, "saveBarSave"), "/presets/household", { ...hiddenFields(v), chats: "new", from: "chats" }),
  };
}

export function settingsTabView(page: Page, v: SettingsView, tab: FormTab): SettingsTabView {
  const groups = formGroups(tab).map((g) => ({
    // A group's id is unique across the three tabs, since a program shows them on one page.
    id: `settings:${tab}:${g.id}`, title: ln(page, g.label), ...(g.about ? { about: ln(page, g.about) } : {}), apply: true, version: v.version,
    inputs: g.keys.map((key) => settingInput(page, key, v)),
    submit: press("save", ln(page, "saveBarSave"), "/settings", { tab, group: g.id, version: v.version }),
  }));
  const zone = Boolean(shownValue("zoneFolder" as SettingKey, v.settings));
  return {
    type: "settings", path: `/settings/${tab}`, title: ln(page, TITLES[tab]), zoneLine: ln(page, "timesAre", { zone: page.zone }), complete: true,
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

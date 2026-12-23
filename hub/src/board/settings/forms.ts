import { SETTING_KEYS, SETTINGS, type SettingKey, type Settings } from "../../settings/settings.ts";
import { esc, t, type Page } from "../html.ts";
import { hiddenFields } from "./agents.ts";
import { asked } from "./amounts.ts";
import { formGroups, householdPreset, settingRow, shownValue } from "./fields.ts";
import { paneHead } from "./shell.ts";
import type { SettingsView, Tab } from "./view.ts";

// Household settings: one form posting /settings with its tab, which saves only the settings it posts (one route, one
// store), the chats' sections first. Its save bar shows how many fields changed and Save changes; with no script the bar is always there.
// Each section holds what a person changes and its advanced tuning, shown only with Show advanced settings.

/** The page's save bar: its count and Discard need the script; Save changes always posts the form. */
const saveBar = (page: Page) => `<div class="savebar" role="region" aria-label="${t(page, "saveBarRegion")}"><span class="sb-t" data-count data-one="${t(page, "saveBarOne")}" data-many="${t(page, "saveBarMany", { n: "{n}" })}"></span>` +
  `<button type="button" class="quiet js-only" data-discard>${t(page, "saveBarDiscard")}</button><button type="submit" class="pri" formnovalidate>${t(page, "saveBarSave")}</button></div>`;

/** The settings set at the install: shown with what they do, never changed here (X16). */
function aboutInstall(page: Page, s: Settings): string {
  const rows = SETTING_KEYS.filter((key) => SETTINGS[key].where === "file").map((key) => {
    const now = (SETTINGS[key].text as (v: unknown) => string)(s[key]);
    const shown = now ? `<span class="mono">${esc(now)}</span>` : `<span class="soft">${t(page, key === "address" ? "settingAddressDefault" : "settingsNone")}</span>`;
    return `<div><dt>${t(page, SETTINGS[key].label)}</dt><dd>${shown}<p class="hint">${t(page, SETTINGS[key].about)}</p></dd></div>`;
  }).join("");
  return `<section class="sgrp" id="about"><h2 class="sgrp-h">${t(page, "householdGroupAbout")}</h2><p class="hint">${t(page, "settingsFileOnly")}</p><dl class="about">${rows}</dl></section>`;
}

/** The shared notes' line: the zone folder and a link to its rules, which change on their own page (SZ07). */
function sharedNotes(page: Page, s: Settings): string {
  const set = Boolean(shownValue("zoneFolder" as SettingKey, s));
  return `<section class="sgrp" id="shared-notes"><h2 class="sgrp-h">${t(page, "householdGroupSharedNotes")}</h2>` +
    (set ? `<p>${t(page, "sharedNotesRules")} <a href="/settings/household/shared-notes">${t(page, "sharedNotesEdit")}</a></p>` : `<p class="soft">${t(page, "sharedNotesNotSet")}</p>`) + `</section>`;
}

/**
 * Show advanced settings: a plain box above the page's sections, which the page's style reads to show the advanced rows,
 * so it works with no script. The script keeps the choice in this browser; a save refused or kept typed on an advanced
 * row ticks it, so the row is seen.
 */
const showAdvanced = (page: Page, on: boolean) =>
  `<label class="show-adv"><input type="checkbox" id="show-advanced" data-advanced${on ? " checked" : ""}>${t(page, "macShowAdvanced")}</label>`;

/**
 * The Chats tab's Default preset section: the household's default preset, its own form as it saves with the presets, for new
 * chats only; the answer comes back to this section.
 */
function agentSection(page: Page, v: SettingsView): string {
  const { value, choices } = householdPreset(v.agents);
  if (!v.agents.presets.length) return "";
  const hidden = Object.entries({ ...hiddenFields(v), chats: "new", from: "chats" }).map(([k, x]) => `<input type="hidden" name="${esc(k)}" value="${esc(x)}">`).join("");
  const select = `<select id="household-preset" name="preset">${choices.map(([id, name]) => `<option value="${esc(id)}"${id === value ? " selected" : ""}>${esc(name)}</option>`).join("")}</select>`;
  const row = `<div class="srow" id="set-household"><div class="srow-t"><label class="srow-l" for="household-preset">${t(page, "settingsGroupPreset")}</label><p class="hint">${t(page, "householdPresetAbout")}</p></div><div class="srow-c">${select}</div></div>`;
  const save = v.copy ? "" : `<div class="actions group-save"><button type="submit" formaction="/presets/household#agent" formnovalidate>${t(page, "settingsSave")}</button></div>`;
  const body = `<h2 class="sgrp-h">${t(page, "settingsGroupPreset")}</h2><p class="hint">${t(page, "aboutPreset")} ${t(page, "aboutChatsOwn")}</p><div class="sgrp-b">${row}</div>${save}`;
  return `<form method="post" action="/presets/household" class="sgrp" id="agent" data-group data-land="agent">${hidden}${v.copy ? `<fieldset disabled class="plain">${body}</fieldset>` : body}</form>`;
}

export function formPane(page: Page, v: SettingsView, tab: Tab, sub: string | undefined, bad?: { key: SettingKey; reason: string }): { title: string; body: string } {
  if (tab === "household" && sub === "shared-notes") {
    return { title: t(page, "zoneRulesHeading"), body: paneHead(page, t(page, "zoneRulesHeading"), t(page, "zoneRulesAbout"), { href: "/settings/household", label: t(page, "tabHousehold") }) +
      `<span class="set-at" id="rules"></span>${v.panes?.rules ?? `<p class="note">${t(page, "storeUnreadable")}</p>`}` };
  }
  const drawn = [...formGroups("chats"), ...formGroups("household")].map((g) => {
    const rows = g.keys.filter((key) => asked(key, v)).map((key) => settingRow(page, key, v, bad));
    const inner = (g.about ? `<p class="hint">${t(page, g.about)}${g.own ? ` ${t(page, "aboutChatsOwn")}` : ""}</p>` : "") + `<div class="sgrp-b">${rows.map((r) => r.html).join("")}</div>`;
    // A section of tuning alone goes with its rows while advanced settings are hidden.
    const only = rows.every((r) => r.advanced) ? " adv-only" : "";
    return { rows, html: `<section class="sgrp${only}" id="${g.id}"><h2 class="sgrp-h">${t(page, g.label)}</h2>${inner}</section>` };
  });
  const groups = drawn.map((g) => g.html).join("");
  const opened = drawn.some((g) => g.rows.some((r) => r.advanced && r.open));
  // On a copy of the settings nothing here can be changed: the fields are read-only and there is no bar (BD47).
  const fields = v.copy ? `<fieldset disabled class="plain">${groups}</fieldset>` : groups;
  const form = `<form method="post" action="/settings" data-bar><input type="hidden" name="version" value="${esc(v.version)}"><input type="hidden" name="tab" value="${tab}">` +
    `<span class="set-at" id="form-top"></span>${fields}${v.copy ? "" : saveBar(page)}</form>`;
  return { title: t(page, "tabHousehold"), body: showAdvanced(page, opened) + agentSection(page, v) + form + sharedNotes(page, v.settings) + aboutInstall(page, v.settings) };
}

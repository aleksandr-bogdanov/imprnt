import { SETTING_KEYS, SETTINGS, type SettingKey, type Settings } from "../../settings/settings.ts";
import { esc, t, type Page } from "../html.ts";
import { hiddenFields } from "./agents.ts";
import { formGroups, householdPreset, settingRow, shownValue } from "./fields.ts";
import { paneHead } from "./shell.ts";
import type { SettingsView, Tab } from "./view.ts";

// Chats, Household and Advanced: each is one form posting /settings with its tab, which saves only the settings it posts
// (one route, one store). Its save bar shows how many fields changed and Save changes; with no script the bar is always
// there. Advanced folds each group, its summary counting what differs from the defaults; a group opens by itself when a
// save there was refused or a value typed there is kept.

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
 * The Chats tab's Agent section: the household's default preset, its own form as it saves with the presets, for new
 * chats only; the answer comes back to this section.
 */
function agentSection(page: Page, v: SettingsView): string {
  const { value, choices } = householdPreset(v.agents);
  if (!v.agents.presets.length) return "";
  const hidden = Object.entries({ ...hiddenFields(v), chats: "new", from: "chats" }).map(([k, x]) => `<input type="hidden" name="${esc(k)}" value="${esc(x)}">`).join("");
  const select = `<select id="household-preset" name="preset">${choices.map(([id, name]) => `<option value="${esc(id)}"${id === value ? " selected" : ""}>${esc(name)}</option>`).join("")}</select>`;
  const row = `<div class="srow" id="set-household"><div class="srow-t"><label class="srow-l" for="household-preset">${t(page, "chatEngine")}</label><p class="hint">${t(page, "householdPresetAbout")}</p></div><div class="srow-c">${select}</div></div>`;
  const save = v.copy ? "" : `<div class="actions group-save"><button type="submit" formaction="/presets/household#agent" formnovalidate>${t(page, "settingsSave")}</button></div>`;
  const body = `<h2 class="sgrp-h">${t(page, "macSectionAgent")}</h2><div class="sgrp-b">${row}</div>${save}`;
  return `<form method="post" action="/presets/household" class="sgrp" id="agent" data-group data-land="agent">${hidden}${v.copy ? `<fieldset disabled class="plain">${body}</fieldset>` : body}</form>`;
}

export function formPane(page: Page, v: SettingsView, tab: Tab, sub: string | undefined, bad?: { key: SettingKey; reason: string }): { title: string; body: string } {
  if (tab === "household" && sub === "shared-notes") {
    return { title: t(page, "zoneRulesHeading"), body: paneHead(page, t(page, "zoneRulesHeading"), t(page, "zoneRulesAbout"), { href: "/settings/household", label: t(page, "tabHousehold") }) +
      `<span class="set-at" id="rules"></span>${v.panes?.rules ?? `<p class="note">${t(page, "storeUnreadable")}</p>`}` };
  }
  const advanced = tab === "advanced";
  const groups = formGroups(tab).map((g) => {
    const rows = g.keys.map((key) => settingRow(page, key, v, bad, advanced));
    const inner = (g.about ? `<p class="hint">${t(page, g.about)}</p>` : "") + `<div class="sgrp-b">${rows.map((r) => r.html).join("")}</div>`;
    if (!advanced) return `<section class="sgrp" id="${g.id}"><h2 class="sgrp-h">${t(page, g.label)}</h2>${inner}</section>`;
    const changed = rows.filter((r) => r.changed).length;
    const open = rows.some((r) => r.open);
    const summary = changed ? t(page, "advGroupChanged", { group: t(page, g.label), changed }) : t(page, g.label);
    return `<details class="sgrp-fold" id="adv-${g.id}"${open ? " open" : ""}><summary><span class="sgrp-h">${summary}</span></summary>${inner}</details>`;
  }).join("");
  // On a copy of the settings nothing here can be changed: the fields are read-only and there is no bar (BD47).
  const fields = v.copy ? `<fieldset disabled class="plain">${groups}</fieldset>` : groups;
  const form = `<form method="post" action="/settings" data-bar><input type="hidden" name="version" value="${esc(v.version)}"><input type="hidden" name="tab" value="${tab}">` +
    `<span class="set-at" id="form-top"></span>${fields}${v.copy ? "" : saveBar(page)}</form>`;
  const extra = tab === "household" ? sharedNotes(page, v.settings) + aboutInstall(page, v.settings) : "";
  return { title: t(page, tab === "chats" ? "settingsGroupChats" : tab === "household" ? "tabHousehold" : "tabAdvanced"), body: (tab === "chats" ? agentSection(page, v) : "") + form + extra };
}

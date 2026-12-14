import { ENGINE_NAMES } from "../../engines/presets.ts";
import { confirm, esc, t, type Page } from "../html.ts";
import type { SettingsView } from "./view.ts";

// Machines and Keys and logins: the machines' cards and the secret store's rows are drawn by their own modules, which
// need the store; the server reads them and these tabs place them. Plan logins (LG02 LG10) are set here: which login a
// plan engine signs in with, for whom, and on which machines; the sign-in itself stays on the provider's page.

export function machinesPane(page: Page, v: SettingsView): string {
  return v.panes?.machines ?? `<p class="note">${t(page, "storeUnreadable")}</p>`;
}

const hiddenOf = (v: SettingsView) => `<input type="hidden" name="version" value="${esc(v.version)}">` +
  (v.people ?? []).map((p) => `<input type="hidden" name="person-label-${p.id}" value="${esc(p.name)}">`).join("");

/** The plan logins: each with its engine, whose it is and its machines, Remove, and Add a plan login with machines by name. */
function planLogins(page: Page, v: SettingsView): string {
  const people = v.people ?? [];
  const machines = v.machines ?? [];
  const who = (person?: string) => (person ? esc(people.find((p) => String(p.id) === person)?.name ?? person) : t(page, "loginEveryone"));
  const named = (ids?: string[]) => ids?.length ? ids.map((m) => machines.find((x) => x.machine === m)?.name ?? m).join(", ") : t(page, "loginEveryMachine");
  const rows = v.agents.logins.map((l) => `<li class="line-row"><span>${t(page, "loginEntry", { engine: t(page, ENGINE_NAMES[l.engine]), person: who(l.person), machines: named(l.machines) })} <a href="/providers/${esc(l.engine)}">${t(page, "readySignIns")}</a></span>` +
    confirm(t(page, "settingRemove"), t(page, "confirmRemoveLogin"), `<form method="post" action="/presets/login">${hiddenOf(v)}<input type="hidden" name="remove" value="yes">` +
      `<input type="hidden" name="engine" value="${esc(l.engine)}"><input type="hidden" name="person" value="${esc(l.person ?? "")}"><input type="hidden" name="machines" value=""><button type="submit" formaction="/presets/login#plan-logins">${t(page, "settingRemove")}</button></form>`) + `</li>`).join("");
  const adding = v.presetDraft?.action === "/presets/login" && v.presetDraft.fields.remove !== "yes";
  const boxes = machines.map((m) => `<label><input type="checkbox" name="machines" value="${esc(m.machine)}">${esc(m.name)}</label>`).join("");
  const add = `<details class="more"${adding ? " open" : ""}><summary>${t(page, "settingsAddLogin")}</summary><form method="post" action="/presets/login" class="form">${hiddenOf(v)}` +
    `<div class="f"><label for="login-engine">${t(page, "presetEngine")}</label><select id="login-engine" name="engine">${(["claude-code", "codex"] as const).map((e) => `<option value="${e}">${t(page, ENGINE_NAMES[e])}</option>`).join("")}</select></div>` +
    `<div class="f"><label for="login-person">${t(page, "loginPerson")}</label><select id="login-person" name="person"><option value="">${t(page, "loginEveryone")}</option>${people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></div>` +
    `<fieldset class="f"><legend>${t(page, "loginMachines")}</legend><div class="checks">${boxes}</div><input type="hidden" name="machines" value=""><p class="hint">${t(page, "loginMachinesNone")}</p></fieldset>` +
    `<div class="actions"><button type="submit" formaction="/presets/login#plan-logins" formnovalidate>${t(page, "presetAdd")}</button></div></form></details>`;
  return `<section class="sgrp" id="plan-logins"><h2 class="sgrp-h">${t(page, "loginsHeading")}</h2><div data-land="plan-logins"><p class="hint">${t(page, "loginsAbout")}</p>` +
    (rows ? `<ul class="lines">${rows}</ul>` : `<p class="empty">${t(page, "loginsNone")}</p>`) + add + `</div></section>`;
}

export function keysPane(page: Page, v: SettingsView): string {
  return `<span class="set-at" id="keys-top"></span>${v.panes?.keys ?? `<p class="note">${t(page, "storeUnreadable")}</p>`}${planLogins(page, v)}`;
}

import { serviceBun } from "../service-bun.ts";
import { availableRelease, newer, releaseVersion } from "../machines/releases.ts";
import type { SQL } from "bun";
import { addOnePerson } from "../chat/people.ts";
import { renamePerson } from "../chat/rename.ts";
import type { Clock } from "../clock.ts";
import type { Home } from "../home.ts";
import { expirePendingJoins, removePendingJoin, rename, sayYes } from "../machines/join.ts";
import { machineRows, type MachineRow } from "../machines/machines.ts";
import { goneOffered, lastSeen, retire, sayGone } from "../machines/retire.ts";
import { latestSettings } from "../machines/settings-copy.ts";
import { askUpdate, lastUpdates, type UpdateRow } from "../machines/update.ts";
import type { Said } from "../store/store.ts";
import { sd } from "./api/parts.ts";
import type { VaultCopies } from "../machines/vault-copies.ts";
import type { Machine } from "../prerequisites.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { confirm, esc, s, t, time, type Page } from "./html.ts";
import { slotsPress, type Kept } from "./slots.ts";

// Settings, Machines: each machine's card with its version, its update and its settings copy, its name, its working
// chats, and for an added machine Remove this machine with Retire and Retire as lost, never on the main machine's; join
// requests with Yes and a name; Update for every machine (IH14 IH21 IH22 IH29 IH30 IH32 IH33 BD50 BD51). Add a person
// (BD49) is answered here too, for People.

export interface MachineCard {
  row: MachineRow;
  seen: Date;
  update?: UpdateRow;
  /** It runs an older copy of the settings than the main machine's newest (IH21). */
  older: boolean;
  available?: string;
  /** Its card offers Retire as lost (IH33). */
  gone: boolean;
}

/** Every machine the Hub expects or that asks to join; a retired one is gone from the Board. */
export async function machineCards(sql: SQL, now: Date, goneAfterDays: number): Promise<MachineCard[]> {
  await expirePendingJoins(sql, now);
  return await storedMachineCards(sql, now, goneAfterDays);
}

/** The same cards read without changing anything, so a join request past its time is still among them (BD65). */
export async function storedMachineCards(sql: SQL, now: Date, goneAfterDays: number): Promise<MachineCard[]> {
  const latest = await latestSettings(sql);
  const updates = await lastUpdates(sql);
  const rows = await machineRows(sql);
  const checked = await availableRelease(sql);
  const current = rows.find(r => r.kind === "main")?.version;
  const release = checked && current && newer(current, checked) ? current : checked;
  const out: MachineCard[] = [];
  for (const row of rows) {
    if (row.state === "retired") continue;
    const seen = await lastSeen(sql, row);
    const update = updates.get(row.machine);
    out.push({
      row, seen, ...(update ? { update } : {}),
      ...(row.state === "joined" && release && row.version !== release ? { available: release } : {}),
      // An older version, or a copy changed on the machine itself, which it keeps instead of a newer one (IH21).
      older: row.kind === "added" && row.state === "joined" && ((latest !== null && row.settings_version !== latest) || row.settings_changed),
      gone: goneOffered(row, seen, now, goneAfterDays),
    });
  }
  return out;
}

const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
/** A press of the machines' part; the address's fragment brings the answer back to the machines. */
const button = (page: Page, action: string, label: Parameters<typeof t>[1], machine?: string, version?: string, quiet = false) =>
  `<form method="post" action="${action}">${machine === undefined ? "" : hidden("machine", machine)}${version === undefined ? "" : hidden("version", version)}<button type="submit"${quiet ? ` class="quiet"` : ""} formaction="${action}#${machine === undefined ? "machines" : `machine-${esc(machine)}`}">${t(page, label)}</button></form>`;

/** How a machine's newest update went, as its card says it, and whether it offers Retry (BD50 IH29). */
export function updateOf(c: MachineCard, said: (one: Said) => string): { state: UpdateRow["state"]; line: string; retry: boolean } | undefined {
  const u = c.update;
  if (!u) return undefined;
  const name = c.row.name;
  const kept = c.row.version ?? line("notRecorded");
  if (u.state === "done") return { state: u.state, line: line("updateLanded", { machine: name, version: u.version ?? kept }), retry: false };
  // A failed recovery cannot say which version the machine keeps (IH29).
  const recovered = u.cause?.key !== "updateCauseNotRecovered" && u.cause?.key !== "updateCauseInterrupted";
  if (u.state === "failed") return { state: u.state, line: line(recovered ? "updateFailed" : "updateFailedBroken", { machine: name, cause: u.cause ? said(u.cause) : "", version: kept }), retry: true };
  return { state: u.state, line: line("updateRunning", { machine: name, step: line(u.step ?? "updateStepAsked") }), retry: false };
}

function updateLine(page: Page, c: MachineCard): string {
  const u = updateOf(c, (one) => sd(page, one));
  if (!u) return "";
  if (u.state === "done") return `<p class="hint">${esc(u.line)}</p>`;
  if (u.retry) return `<div class="note strong"><p>${esc(u.line)}</p><div class="actions">${button(page, "/machines/update", "updateRetry", c.row.machine)}</div></div>`;
  return `<p class="note"><span class="working">${esc(u.line)}</span></p>`;
}

/** Machines: the update note, a card per machine, then join requests; a Retire as lost preview when one was asked for. */
export function machinesSection(page: Page, cards: MachineCard[] | undefined, preview?: { machine: string; text: Line }, slots?: Map<string, string>): string {
  if (cards === undefined) return `<p class="note">${t(page, "storeUnreadable")}</p>`;
  const available = cards.find((c) => c.available)?.available;
  // Updating every machine asks once, in place (BD50).
  const update = available ? `<div class="note"><p>${t(page, "updateAvailable", { version: available })}</p>` +
    confirm(t(page, "updateButton"), t(page, "confirmUpdate", { version: available }), button(page, "/machines/update", "updateButton", undefined, available)) + `</div>` : "";
  const asking = cards.filter((c) => c.row.state === "asking").map((c) => {
    const r = c.row;
    return `<li class="mach-row"><h3>${t(page, "machineWantsToJoin", { machine: r.machine })}</h3><form method="post" action="/machines/yes">${hidden("machine", r.machine)}${hidden("request", r.request_id)}` +
      `<div class="field"><label for="join-${esc(r.machine)}">${t(page, "machineNameLabel")}</label><div class="row"><input id="join-${esc(r.machine)}" class="short" autocomplete="off" autocapitalize="off" spellcheck="false" name="name" value="${esc(r.machine)}"><button type="submit" formaction="/machines/yes#joins">${t(page, "machineYes")}</button></div></div></form>` +
      `<div class="actions">${confirm(t(page, "machineRemovePending"), t(page, "confirmRemovePending", { machine: r.machine }),
        `<form method="post" action="/machines/remove-pending">${hidden("machine", r.machine)}${hidden("request", r.request_id)}<button type="submit" formaction="/machines/remove-pending#joins">${t(page, "machineRemovePending")}</button></form>`)}</div></li>`;
  }).join("");
  const joins = `<section class="sgrp" id="joins-group"><h2 class="sgrp-h">${t(page, "machineJoinRequests")}</h2><span class="set-at" id="joins"></span>` +
    (asking ? `<ul class="machines">${asking}</ul>` : `<p class="hint">${t(page, "machineJoinNone")}</p>`) + `</section>`;
  const list = cards.filter((c) => c.row.state !== "asking").map((c) => {
    const r = c.row;
    const added = r.kind === "added";
    const id = `machine-${esc(r.machine)}`;
    const shown = preview?.machine === r.machine ? `<div class="note strong"><p>${esc(preview.text)}</p><div class="actions">${button(page, "/machines/retire-gone", "goneButton", r.machine)}</div></div>` : "";
    // Retiring is for good, so it asks once in place; Retire as lost keeps its own preview of what is lost (IH33). Both
    // sit in one fold, away from the everyday parts of the card.
    const retire = added ? `<details class="more"${shown ? " open" : ""}><summary>${t(page, "machineRemoveFold")}</summary><div class="more-body"><p class="hint">${t(page, c.gone ? "retireGoneAbout" : "retireChoicesAbout")}</p>${shown}<div class="actions">` +
      (c.gone ? button(page, "/machines/gone-preview", "goneButton", r.machine, undefined, true) : button(page, "/machines/gone", "goneSay", r.machine, undefined, true)) +
      confirm(t(page, "retireButton"), t(page, "confirmRetire", { machine: r.name }), button(page, "/machines/retire", "retireButton", r.machine)) + `</div></div></details>` : "";
    const name = `<details class="more"><summary>${t(page, "machineEditName")}</summary><form method="post" action="/machines/name">${hidden("machine", r.machine)}<div class="field"><label for="name-${id}">${t(page, "machineNameLabel")}</label><div class="row"><input id="name-${id}" class="short" autocomplete="off" autocapitalize="off" spellcheck="false" name="name" value="${esc(r.name)}"><button type="submit" formaction="/machines/name#${id}">${t(page, "machineRename")}</button></div></div></form></details>`;
    return `<li class="mach-row" id="${id}" data-land="${id}"><div class="sr-head"><h3>${esc(r.name)}</h3><span class="soft">${t(page, added ? "machineAddedKind" : "machineMainKind")}</span></div>` +
      `<p class="hint">${t(page, "machineLastSeen", { time: time(page, c.seen) })}. ${t(page, "machineVersion", { version: r.version ?? line("notRecorded") })}</p>` +
      // The main machine's logs are read on the Board (BD66).
      (added ? "" : `<p class="hint"><a href="/logs">${t(page, "navLogs")}</a></p>`) +
      (c.older ? `<p class="note">${t(page, "settingsOlderCopy", { machine: r.name })}</p>` : "") + updateLine(page, c) +
      (slots?.get(r.machine) ?? "") + name + retire + `</li>`;
  }).join("");
  return `<span class="set-at" id="machines"></span>${update}<ul class="machines">${list}</ul>${joins}`;
}

export interface MachinePressDeps { home: Home; sql: SQL; clock: Clock; vaultCopies: VaultCopies; /** The main machine, this one. */ machine: string }

export type Pressed = { notice?: Line; preview?: { machine: string; text: Line }; kept?: Kept } | null;

/** A press on the machines' part of Settings: what the page says after it, or null for a press about no such machine. */
export async function machinePress(d: MachinePressDeps, action: string, form: { get(name: string): unknown }): Promise<Pressed> {
  const machine = String(form.get("machine") ?? "");
  const now = d.clock.now();
  const goneAfterDays = readSettings(d.home.settings).settings.goneAfter;
  const named = async () => (await d.sql`select name from machines where machine = ${machine}` as { name: string }[])[0]?.name ?? machine;
  switch (action) {
    case "remove-pending": return await removePendingJoin(d.sql, machine, String(form.get("request") ?? "")) ? { notice: line("machinePendingRemoved", { machine }) } : null;
    case "yes": { const said = await sayYes(d, machine, String(form.get("name") ?? ""), now, String(form.get("request") ?? "")); return said ? { notice: said } : null; }
    case "name": { const said = await rename(d.sql, machine, String(form.get("name") ?? "")); return said ? { notice: said } : null; }
    case "update": {
      if (!machine) {
        const offered = form.get("version");
        if (!releaseVersion(offered)) return null;
        const asked = await askUpdate(d.sql, now, undefined, offered);
        // A press that asks nothing new still answers: each machine runs that version or is updating (BD50).
        return { notice: line(asked.length ? "updateAsked" : "updateNothingAsked") };
      }
      if (!(await d.sql`select 1 from machines where machine = ${machine} and state = 'joined'`).length) return null;
      const asked = await askUpdate(d.sql, now, machine);
      return { notice: asked.length ? line("updateRetryAsked", { machine: await named() }) : line("updateNothingAsked") };
    }
    case "retire": { const r = await retire({ ...d, goneAfterDays }, machine, "retired", now); return r ? { notice: r.line } : null; }
    case "gone": { const said = await sayGone(d.sql, machine); return said ? { notice: said } : null; }
    case "gone-preview": {
      const row = (await d.sql`select * from machines where machine = ${machine} and kind = 'added' and state = 'joined'` as MachineRow[])[0];
      if (!row) return null;
      const seen = await lastSeen(d.sql, row);
      if (!goneOffered(row, seen, now, goneAfterDays)) return null;
      const zone = readSettings(d.home.settings).settings.timeZone;
      const at = (when: Date) => time({ zone, gaps: [], dashboards: false }, when);
      const synced = await d.vaultCopies.lastSync(machine);
      const text = synced ? line("gonePreview", { machine: row.name, time: at(seen), synced: at(synced) }) : line("gonePreviewNeverSynced", { machine: row.name, time: at(seen) });
      return { preview: { machine, text } };
    }
    case "retire-gone": { const r = await retire({ ...d, goneAfterDays }, machine, "gone", now); return r ? { notice: r.line } : null; }
    // A machine's working chats (SL10 SL12 SL28): only a machine of the household.
    case "slots":
    case "slots-use": {
      if (!(await d.sql`select 1 from machines where machine = ${machine} and state = 'joined'`).length) return null;
      return await slotsPress(d.sql, d.home.settings, readSettings(d.home.settings), action, form, now);
    }
  }
  return null;
}

/** Lines said one after another: a Board line ends with no full stop, so each but the last gets one here. */
const sentences = (lines: string[]) => lines.map((l, i) => i < lines.length - 1 && !/[.!?]$/.test(l) ? `${l}.` : l).join(" ");

/**
 * Add a person pressed: the install's step for one person, on this machine, with a vault they have if named (BD49
 * IH26). What the page says, and the name its form comes back with when Add stopped: the one typed, or the app's own
 * once it is known.
 */
export async function personPress(d: { home: Home; sql: SQL; clock: Clock; machine: string; programs: Machine }, form: { get(name: string): unknown }): Promise<{ said: Line; name?: string }> {
  const r = await addOnePerson({ home: d.home, programs: d.programs, clock: d.clock, machine: d.machine, hub: { bun: serviceBun(d.programs.path) } }, d.sql, String(form.get("accounts") ?? ""), String(form.get("name") ?? ""), String(form.get("vault") ?? ""));
  if ("added" in r) {
    const added = line("personAddedBoard", r.added);
    return { said: r.warning.length ? line("personAddedBoardWarned", { added, warning: sentences(r.warning) }) : added };
  }
  const name = r.name ?? String(form.get("name") ?? "");
  if (r.notice) return { said: r.notice, name };
  return { said: line("personNotAdded", { reason: sentences(r.refused) || line("personBadAccount", { answer: String(form.get("accounts") ?? "") }) }), name };
}

/** Rename pressed on a person's card (BD60): what the page says, or null for no such person. */
export async function renamePress(d: { home: Home; sql: SQL; clock: Clock; machine: string; programs: Machine }, form: { get(name: string): unknown }): Promise<Line | null> {
  const person = Number(form.get("person"));
  if (!Number.isSafeInteger(person)) return null;
  return await renamePerson({ home: d.home, programs: d.programs, clock: d.clock, machine: d.machine, hub: { bun: serviceBun(d.programs.path) } }, d.sql, person, String(form.get("name") ?? ""));
}

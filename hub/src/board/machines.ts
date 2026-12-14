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
import type { VaultCopies } from "../machines/vault-copies.ts";
import type { Machine } from "../prerequisites.ts";
import { readSettings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { confirm, esc, s, section, t, time, type Page } from "./html.ts";

/**
 * A Settings section whose name is an anchor inside its fold: a browser opens a closed fold to show a fragment that
 * points inside it, so an index tap or a press that returns to "#name" lands on the section opened.
 */
export const part = (id: string, heading: string, inner: string, opts: { meta?: string; open?: boolean } = {}) =>
  section(`${id}-part`, heading, `<span class="set-at" id="${id}"></span>${inner}`, opts);
import { slotsPress, type Kept } from "./slots.ts";

// The Board's part for the household's machines and Add a person, on Settings: each machine's card with its version,
// its update and its settings copy, a join request with Yes and a name, Update for every machine, Retire machine on an
// added machine's card and Retire as gone once it is offered, never on the main machine's (IH14 IH21 IH22 IH29 IH30
// IH32 IH33 BD49 BD50 BD51).

export interface MachineCard {
  row: MachineRow;
  seen: Date;
  update?: UpdateRow;
  /** It runs an older copy of the settings than the main machine's newest (IH21). */
  older: boolean;
  available?: string;
  /** Its card offers Retire as gone (IH33). */
  gone: boolean;
}

/** Every machine the Hub expects or that asks to join; a retired one is gone from the Board. */
export async function machineCards(sql: SQL, now: Date, goneAfterDays: number): Promise<MachineCard[]> {
  await expirePendingJoins(sql, now);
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
  `<form method="post" action="${action}">${machine === undefined ? "" : hidden("machine", machine)}${version === undefined ? "" : hidden("version", version)}<button type="submit"${quiet ? ` class="quiet"` : ""} formaction="${action}#machines">${t(page, label)}</button></form>`;

/** How a machine's newest update went, as its card says it (BD50). */
function updateLine(page: Page, c: MachineCard): string {
  const u = c.update;
  if (!u) return "";
  const name = c.row.name;
  const kept = c.row.version ?? line("notRecorded");
  if (u.state === "done") return `<p class="hint">${t(page, "updateLanded", { machine: name, version: u.version ?? kept })}</p>`;
  // A failed recovery cannot say which version the machine keeps (IH29).
  const recovered = u.cause?.key !== "updateCauseNotRecovered" && u.cause?.key !== "updateCauseInterrupted";
  if (u.state === "failed") return `<div class="note strong"><p>${t(page, recovered ? "updateFailed" : "updateFailedBroken", { machine: name, cause: u.cause ? s(page, u.cause) : "", version: kept })}</p><div class="actions">${button(page, "/machines/update", "updateRetry", c.row.machine)}</div></div>`;
  return `<p class="note"><span class="working">${t(page, "updateRunning", { machine: name, step: line(u.step ?? "updateStepAsked") })}</span></p>`;
}

/**
 * The machines' part of Settings, a section of its own with a card per machine, with a Retire as gone preview when one
 * was asked for. A press on a machine's working chats comes back to them open.
 */
export function machinesSection(page: Page, cards: MachineCard[] | undefined, preview?: { machine: string; text: Line }, slots?: Map<string, string>, press?: { action: string; machine?: string }): string {
  const wrap = (inner: string, open = false) => part("machines", t(page, "settingsSectionMachines"), inner, { open, meta: esc((cards ?? []).filter((c) => c.row.state !== "asking").map((c) => c.row.name).join(", ")) });
  const slotsOpen = (machine: string) => press?.machine === machine && (press.action === "/machines/slots" || press.action === "/machines/slots-use");
  if (cards === undefined) return wrap(`<p class="note">${t(page, "storeUnreadable")}</p>`);
  const shownPreview = preview ? `<div class="note strong set-gone"><p>${esc(preview.text)}</p><div class="actions">${button(page, "/machines/retire-gone", "goneButton", preview.machine)}</div></div>` : "";
  const available = cards.find((c) => c.available)?.available;
  // Updating every machine asks once, in place (BD50).
  const update = available ? `<div class="note set-update"><p>${t(page, "updateAvailable", { version: available })}</p>` +
    confirm(t(page, "updateButton"), t(page, "confirmUpdate", { version: available }), button(page, "/machines/update", "updateButton", undefined, available)) + `</div>` : "";
  const list = cards.map((c) => {
    const r = c.row;
    if (r.state === "asking") {
      return `<li class="set-card"><div class="card-head"><h3>${t(page, "machineWantsToJoin", { machine: r.machine })}</h3></div><form method="post" action="/machines/yes">${hidden("machine", r.machine)}${hidden("request", r.request_id)}` +
        `<div class="field"><label for="join-${esc(r.machine)}">${t(page, "machineNameLabel")}</label><div class="row"><input id="join-${esc(r.machine)}" class="short" autocomplete="off" autocapitalize="off" spellcheck="false" name="name" value="${esc(r.machine)}"><button type="submit" formaction="/machines/yes#machines">${t(page, "machineYes")}</button></div></div></form>` +
        `<div class="actions">${confirm(t(page, "machineRemovePending"), t(page, "confirmRemovePending", { machine: r.machine }),
          `<form method="post" action="/machines/remove-pending">${hidden("machine", r.machine)}${hidden("request", r.request_id)}<button type="submit" formaction="/machines/remove-pending#machines">${t(page, "machineRemovePending")}</button></form>`)}</div></li>`;
    }
    const added = r.kind === "added";
    // Retiring is for good, so it asks once in place; Retire as gone keeps its own preview of what is lost (IH33).
    // The gone press comes first: it only marks or previews, while Retire, the final step, asks once beside it.
    const retire = added ? (c.gone ? button(page, "/machines/gone-preview", "goneButton", r.machine, undefined, true) : button(page, "/machines/gone", "goneSay", r.machine, undefined, true)) +
      confirm(t(page, "retireButton"), t(page, "confirmRetire", { machine: r.name }), button(page, "/machines/retire", "retireButton", r.machine)) : "";
    const id = `machine-${esc(r.machine)}`;
    return `<li class="set-card" id="${id}"><h3>${esc(r.name)}</h3>` +
      `<p class="hint">${t(page, added ? "machineAddedKind" : "machineMainKind")}</p>` +
      `<p class="hint">${t(page, "machineLastSeen", { time: time(page, c.seen) })} · ${t(page, "machineVersion", { version: r.version ?? line("notRecorded") })}</p>` +
      (c.older ? `<p class="note">${t(page, "settingsOlderCopy", { machine: r.name })}</p>` : "") + updateLine(page, c) +
      `<form method="post" action="/machines/name">${hidden("machine", r.machine)}<div class="field"><label for="name-${id}">${t(page, "machineNameLabel")}</label><div class="row"><input id="name-${id}" class="short" autocomplete="off" autocapitalize="off" spellcheck="false" name="name" value="${esc(r.name)}"><button type="submit" formaction="/machines/name#${id}">${t(page, "machineRename")}</button></div></div></form>` +
      // Retire sits right under the name it acts on; the working chats, often long, come last.
      (retire ? `<div class="actions">${retire}</div><p class="hint">${t(page, c.gone ? "retireGoneAbout" : "retireChoicesAbout")}</p>` : "") +
      (slots?.has(r.machine) ? `<details class="fold set-slots"${slotsOpen(r.machine) ? " open" : ""}><summary>${t(page, "slotsHeading")}</summary><div class="stack">${slots.get(r.machine)}</div></details>` : "") + `</li>`;
  }).join("");
  return wrap(shownPreview + update + `<ul class="cards set-cards">${list}</ul>`, preview !== undefined);
}

/** Add a person on Settings (BD49), a section of its own. */
export function addPersonSection(page: Page): string {
  // The account's shape is shown in words: an example of real account numbers would read as an id (X03).
  return part("add-person", t(page, "personAddHeading"), `<p class="hint">${t(page, "personAddAbout")}</p><form method="post" action="/people/add">` +
    `<div class="field"><label for="accounts">${t(page, "personAddLabel")}</label><input id="accounts" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${t(page, "personAddPlaceholder")}" name="accounts" value="">` +
    `<p class="hint">${t(page, "personAddExample")}</p></div>` +
    `<div class="field"><label for="person-name">${t(page, "personAddNameLabel")}</label><input id="person-name" autocomplete="off" spellcheck="false" name="name" value="">` +
    `<p class="hint">${t(page, "personAddNameHint")}</p></div>` +
    // A vault the person already has on this machine, used where it is; empty for a new one (IH26).
    `<div class="field"><label for="vault">${t(page, "personVaultLabel")}</label><input id="vault" autocomplete="off" autocapitalize="off" spellcheck="false" name="vault" value="">` +
    `<p class="hint">${t(page, "personVaultAbout")}</p></div>` +
    `<div class="actions"><button type="submit" formaction="/people/add#add-person">${t(page, "personAddButton")}</button></div></form>`);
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

/**
 * Add a person pressed: the install's step for one person, on this machine, with a vault they have if named (BD49
 * IH26). What the page says, and the name its form comes back with when Add stopped: the one typed, or the app's own
 * once it is known.
 */
export async function personPress(d: { home: Home; sql: SQL; clock: Clock; machine: string; programs: Machine }, form: { get(name: string): unknown }): Promise<{ said: Line; name?: string }> {
  const r = await addOnePerson({ home: d.home, programs: d.programs, clock: d.clock, machine: d.machine, hub: { bun: serviceBun(d.programs.path) } }, d.sql, String(form.get("accounts") ?? ""), String(form.get("name") ?? ""), String(form.get("vault") ?? ""));
  if ("added" in r) {
    const added = line("personAddedBoard", r.added);
    return { said: r.warning.length ? line("personAddedBoardWarned", { added, warning: r.warning.join(" ") }) : added };
  }
  const name = r.name ?? String(form.get("name") ?? "");
  if (r.notice) return { said: r.notice, name };
  return { said: line("personNotAdded", { reason: r.refused.join(" ") || line("personBadAccount", { answer: String(form.get("accounts") ?? "") }) }), name };
}

/** Rename pressed on a person's card (BD60): what the page says, or null for no such person. */
export async function renamePress(d: { home: Home; sql: SQL; clock: Clock; machine: string; programs: Machine }, form: { get(name: string): unknown }): Promise<Line | null> {
  const person = Number(form.get("person"));
  if (!Number.isSafeInteger(person)) return null;
  return await renamePerson({ home: d.home, programs: d.programs, clock: d.clock, machine: d.machine, hub: { bun: serviceBun(d.programs.path) } }, d.sql, person, String(form.get("name") ?? ""));
}

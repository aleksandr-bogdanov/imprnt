import type { SQL } from "bun";
import { machineSlots, parseSlot, saveMachineSlots, SLOT_ABOUTS, SLOT_LABELS, SLOT_RANGES, underSettingsLock, type MachineSlots, type Read } from "../settings/settings.ts";
import { gigabytes, holdsThisWeek, recommend } from "../slots/memory.ts";
import { slotCount } from "../slots/slots.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { esc, t, type Page } from "./html.ts";

// Each machine's working chats on Settings (SL10 SL11 SL12 SL15 SL26 SL28): its numbers, its recommended number with
// what it is made of and a Use button, the answers it held for memory this week, and a number above the recommendation
// saved only after a warning that names it. Status's warning has the same Use button. Every form here keeps the
// settings' stale-page rule: a save from a page opened before another change is refused, and what was typed stays (BD46).

const KEYS = Object.keys(SLOT_RANGES) as (keyof MachineSlots)[];

/** What each number counts, shown beside its field. */
const SLOT_UNITS: Record<keyof MachineSlots, LineKey> = { maxWorking: "statusUnitChats", spare: "statusUnitChats", fewest: "statusUnitChats", margin: "statusUnitMegabytes", ownLimit: "statusUnitMegabytes" };

type Typed = Partial<Record<keyof MachineSlots, string>>;

/**
 * A save of one machine's numbers the Board did not make: what was typed, kept in its fields (BD46); with `fits`, held
 * back because Max working chats was above the recommended number, to be saved anyway from the page it was typed on (SL12).
 */
export interface Kept { machine: string; typed: Typed; version: string; fits?: number }

const hidden = (name: string, value: string | number) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
/** A machine's card on Settings, which a press on its working chats comes back to. */
const cardId = (machine: string) => `machine-${esc(machine)}`;

/**
 * The Use button that sets a machine's Max working chats to its recommended number, from a page of the settings'
 * `version` (SL12 SL28); `from` names the page that answers a press that saved, when it is not Settings.
 */
export const useButton = (page: Page, machine: string, fits: number, version: string, from?: "status") =>
  `<form method="post" action="/machines/slots-use">${hidden("machine", machine)}${hidden("fits", fits)}${hidden("version", version)}${from ? hidden("from", from) : ""}<button type="submit"${from ? "" : ` formaction="/machines/slots-use#${cardId(machine)}"`}>${t(page, "buttonUseSlots", { fits })}</button></form>`;

/** One machine's working chats part of its card. */
export async function slotsPart(sql: SQL, page: Page, read: Read, machine: string, name: string, now: Date, kept?: Kept): Promise<string> {
  const set = machineSlots(read, machine);
  const count = await slotCount(sql, read, machine);
  const rec = await recommend(sql, read, machine, now);
  const out: string[] = [`<h4>${t(page, "slotsHeading")}</h4>`];
  // Below the minimum, it runs as the minimum and says so (SL11).
  if (count.set < count.minimum) out.push(`<p>${t(page, "slotsBelowWhat", { machine: name, set: count.set, least: count.minimum })} ${t(page, "slotsBelowTodo")}</p>`);
  if (rec) {
    // What it is made of shows from the first estimate on (SL28).
    if (rec.first) out.push(`<p>${t(page, "slotsRecommendedFirst", { fits: rec.fits, days: rec.days })}</p>`);
    out.push(`<p>${t(page, "slotsRecommended", { fits: rec.fits, size: rec.size, engine: rec.engine, free: gigabytes(rec.free), days: rec.days })}</p>`);
    out.push(useButton(page, machine, rec.fits, read.version));
  }
  out.push(`<p class="hint">${t(page, "slotsHolds", { held: await holdsThisWeek(sql, machine, now) })}</p>`);
  const typed = kept?.machine === machine ? kept.typed : undefined;
  if (typed && kept!.fits !== undefined) {
    out.push(`<p>${t(page, "slotsAbove", { fits: kept!.fits })}</p><form method="post" action="/machines/slots">${hidden("machine", machine)}${hidden("version", kept!.version)}${hidden("anyway", "1")}` +
      KEYS.filter((k) => typed[k] !== undefined).map((k) => hidden(k, typed[k]!)).join("") + `<button type="submit" formaction="/machines/slots#${cardId(machine)}">${t(page, "buttonSaveAnyway")}</button></form>`);
  }
  const fields = KEYS.map((k) => {
    const v = typed?.[k] ?? (set[k] === null ? "" : String(set[k]));
    const r = SLOT_RANGES[k];
    // A whole number in its range, with its unit; a refused value that is no number stays as typed, in a text box (BD46).
    const kind = /^\d*$/.test(v) ? `type="number" min="${r.min}" max="${r.max}" step="1"` : `type="text"`;
    const id = `slots-${esc(machine.replace(/[^A-Za-z0-9_-]/g, "-"))}-${k}`;
    return `<div class="field"><label for="${id}">${t(page, SLOT_LABELS[k])}</label><div class="with-unit"><input ${kind} inputmode="numeric" id="${id}" name="${k}" value="${esc(v)}">` +
      `<span class="unit">${t(page, SLOT_UNITS[k])}</span></div><p class="hint">${t(page, SLOT_ABOUTS[k])}</p></div>`;
  }).join("");
  out.push(`<form method="post" action="/machines/slots">${hidden("machine", machine)}${hidden("version", read.version)}${fields}<div class="actions"><button type="submit" formaction="/machines/slots#${cardId(machine)}">${t(page, "settingsSave")}</button></div></form>`);
  return out.join("");
}

/** The settings as they would be with what was typed for a machine; null when something typed is no value. */
function proposed(read: Read, machine: string, typed: Typed): Read | null {
  const own: Partial<MachineSlots> = { ...read.machines[machine] };
  for (const k of KEYS) {
    if (typed[k] === undefined) continue;
    const parsed = parseSlot(k, typed[k]!);
    if ("reason" in parsed) return null;
    (own as Record<string, number | null>)[k] = parsed.value;
  }
  return { ...read, machines: { ...read.machines, [machine]: own } };
}

/**
 * A save of one machine's numbers on Settings: refused like any setting's, its typed values kept (BD46), and held back
 * once with a warning when Max working chats would be above the number recommended for the settings it saves (SL10
 * SL12). Use sets it to the number its button names, from the page's version too (SL28).
 */
export async function slotsPress(sql: SQL, file: string, read: Read, action: "slots" | "slots-use", form: { get(name: string): unknown }, now: Date): Promise<{ notice?: Line; kept?: Kept }> {
  const machine = String(form.get("machine") ?? "");
  const version = String(form.get("version") ?? "");
  const typed: Typed = {};
  if (action === "slots-use") typed.maxWorking = String(form.get("fits") ?? "");
  else for (const k of KEYS) { const v = form.get(k); if (typeof v === "string") typed[k] = v; }
  const next = proposed(read, machine, typed);
  if (action === "slots" && form.get("anyway") !== "1" && next) {
    const after = machineSlots(next, machine);
    const was = await recommend(sql, read, machine, now);
    const rec = await recommend(sql, next, machine, now);
    // Warned when the number, or what it is measured against, moves to above the recommendation.
    if (rec && after.maxWorking > rec.fits && (after.maxWorking !== machineSlots(read, machine).maxWorking || rec.fits !== was?.fits)) {
      return { kept: { machine, typed, version, fits: rec.fits } };
    }
  }
  const r = await underSettingsLock(sql, () => saveMachineSlots(file, version, machine, typed));
  return r.ok ? { notice: line("settingsSaved") } : { notice: r.line, kept: { machine, typed, version } };
}

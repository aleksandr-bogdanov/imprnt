import type { SQL } from "bun";
import { machineSlots, parseSlot, saveMachineSlots, SLOT_ABOUTS, SLOT_LABELS, SLOT_RANGES, underSettingsLock, type MachineSlots, type Read } from "../settings/settings.ts";
import { gigabytes, holdsThisWeek, recommend } from "../slots/memory.ts";
import { slotCount } from "../slots/slots.ts";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { esc, t, type Page } from "./html.ts";
import { ln } from "./api/parts.ts";

// Each machine's working chats on Settings (SL10 SL11 SL12 SL15 SL26 SL28): its numbers, its recommended number with
// what it is made of and a Use button, the answers it held for memory this week, and a number above the recommendation
// saved only after a warning that names it. Status's warning has the same Use button. Every form here keeps the
// settings' stale-page rule: a save from a page opened before another change is refused, and what was typed stays (BD46).

export const SLOT_KEYS = Object.keys(SLOT_RANGES) as (keyof MachineSlots)[];
const KEYS = SLOT_KEYS;

/** What each number counts, shown beside its field. */
export const SLOT_UNITS: Record<keyof MachineSlots, LineKey> = { maxWorking: "statusUnitChats", spare: "statusUnitChats", fewest: "statusUnitChats", margin: "statusUnitMegabytes", ownLimit: "statusUnitMegabytes" };

export type Typed = Partial<Record<keyof MachineSlots | "sendAgain", string>>;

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

/**
 * One machine's working chats as the store and the settings hold them: its numbers, how many it may run, the number
 * that fits with what it is made of, the answers it held for memory this week, and its Send again after (CT02).
 */
export async function slotsData(sql: SQL, read: Read, machine: string, now: Date) {
  return {
    set: machineSlots(read, machine),
    count: await slotCount(sql, read, machine),
    rec: await recommend(sql, read, machine, now),
    held: await holdsThisWeek(sql, machine, now),
    again: String((await sql`select send_again_after from in_touch where machine = ${machine}` as { send_again_after: number }[])[0]?.send_again_after ?? 30),
  };
}
export type SlotsData = Awaited<ReturnType<typeof slotsData>>;

/** The lines beside the numbers: below the minimum (SL11), and what the recommended number is made of (SL28). */
export function slotsLines(page: Page, d: SlotsData, name: string): { below?: string; recommended: string[]; held: string } {
  const rec = d.rec;
  return {
    // Below the minimum, it runs as the minimum and says so (SL11).
    ...(d.count.set < d.count.minimum ? { below: `${ln(page, "slotsBelowWhat", { machine: name, set: d.count.set, least: d.count.minimum })} ${ln(page, "slotsBelowTodo")}` } : {}),
    // What it is made of shows from the first estimate on (SL28).
    recommended: rec ? [...(rec.first ? [ln(page, "slotsRecommendedFirst", { fits: rec.fits, days: rec.days })] : []),
      ln(page, "slotsRecommended", { fits: rec.fits, size: rec.size, engine: rec.engine, free: gigabytes(rec.free), days: rec.days })] : [],
    held: ln(page, "slotsHolds", { held: d.held }),
  };
}

/** What a field of a machine's numbers shows: what was typed and kept, else its setting. */
export const slotValue = (d: SlotsData, k: keyof MachineSlots | "sendAgain", typed?: Typed): string =>
  typed?.[k] ?? (k === "sendAgain" ? d.again : d.set[k] === null ? "" : String(d.set[k]));

/** One machine's working chats part of its card. */
export async function slotsPart(sql: SQL, page: Page, read: Read, machine: string, name: string, now: Date, kept?: Kept): Promise<string> {
  const d = await slotsData(sql, read, machine, now);
  const rec = d.rec;
  const lines = slotsLines(page, d, name);
  const out: string[] = [];
  if (lines.below) out.push(`<p>${esc(lines.below)}</p>`);
  for (const l of lines.recommended) out.push(`<p>${esc(l)}</p>`);
  if (rec) out.push(useButton(page, machine, rec.fits, read.version));
  out.push(`<p class="hint">${esc(lines.held)}</p>`);
  const typed = kept?.machine === machine ? kept.typed : undefined;
  if (typed && kept!.fits !== undefined) {
    out.push(`<p>${t(page, "slotsAbove", { fits: kept!.fits })}</p><form method="post" action="/machines/slots">${hidden("machine", machine)}${hidden("version", kept!.version)}${hidden("anyway", "1")}` +
      KEYS.filter((k) => typed[k] !== undefined).map((k) => hidden(k, typed[k]!)).join("") + (typed.sendAgain !== undefined ? hidden("sendAgain", typed.sendAgain) : "") + `<button type="submit" formaction="/machines/slots#${cardId(machine)}">${t(page, "buttonSaveAnyway")}</button></form>`);
  }
  const field = (k: keyof MachineSlots) => {
    const v = slotValue(d, k, typed);
    const r = SLOT_RANGES[k];
    // A whole number in its range, with its unit; a refused value that is no number stays as typed, in a text box (BD46).
    const kind = /^\d*$/.test(v) ? `type="number" min="${r.min}" max="${r.max}" step="1"` : `type="text"`;
    const id = `slots-${esc(machine.replace(/[^A-Za-z0-9_-]/g, "-"))}-${k}`;
    return `<div class="field"><label for="${id}">${t(page, SLOT_LABELS[k])}</label><div class="with-unit"><input ${kind} inputmode="numeric" id="${id}" name="${k}" value="${esc(v)}">` +
      `<span class="unit">${t(page, SLOT_UNITS[k])}</span></div>${SLOT_ABOUTS[k] ? `<p class="hint">${t(page, SLOT_ABOUTS[k])}</p>` : ""}</div>`;
  };
  // How long the main machine waits before it sends a message to this machine again, kept with the machine (CT02).
  const again = slotValue(d, "sendAgain", typed);
  const sendId = `send-again-${esc(machine.replace(/[^A-Za-z0-9_-]/g, "-"))}`;
  const sendAgain = `<div class="field"><label for="${sendId}">${t(page, "machineSendAgain")}</label><div class="with-unit"><input id="${sendId}" type="number" name="sendAgain" min="1" max="3600" step="1" inputmode="numeric" value="${esc(again)}">` +
    `<span class="unit">${t(page, "statusUnitSeconds")}</span></div><p class="hint">${t(page, "statusSendAgainHint")}</p></div>`;
  const more = KEYS.filter((k) => k !== "maxWorking");
  const open = typed !== undefined && (more.some((k) => typed[k] !== undefined && typed[k] !== String(d.set[k] ?? "")) || typed.sendAgain !== undefined);
  out.push(`<form method="post" action="/machines/slots" data-group>${hidden("machine", machine)}${hidden("version", read.version)}${field("maxWorking")}` +
    `<details class="more"${open ? " open" : ""}><summary>${t(page, "machineAdvanced")}</summary><div class="more-body">${more.map(field).join("")}${sendAgain}</div></details>` +
    `<div class="actions group-save"><button type="submit" formaction="/machines/slots#${cardId(machine)}">${t(page, "settingsSave")}</button></div></form>`);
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
  // Send again after is kept with the machine in the store, written once the settings saved (CT02).
  const again = action === "slots" ? form.get("sendAgain") : null;
  const seconds = typeof again === "string" ? again.trim() : "";
  if (seconds && (!/^\d+$/.test(seconds) || Number(seconds) < 1 || Number(seconds) > 3600)) {
    return { notice: line("settingsBad", { setting: line("machineSendAgain"), reason: line("badSeconds", { min: 1, max: 3600 }) }), kept: { machine, typed: { ...typed, sendAgain: seconds }, version } };
  }
  const slots = Object.fromEntries(Object.entries(typed).filter(([k]) => k !== "sendAgain")) as Typed;
  const r = await underSettingsLock(sql, () => saveMachineSlots(file, version, machine, slots as Partial<Record<keyof MachineSlots, string>>));
  if (!r.ok) return { notice: r.line, kept: { machine, typed: { ...typed, ...(seconds ? { sendAgain: seconds } : {}) }, version } };
  // A machine not heard from yet is kept as not in touch: its time is none of its own.
  if (seconds) await sql`insert into in_touch (machine, at, send_again_after) values (${machine}, to_timestamp(0), ${Number(seconds)})
                         on conflict (machine) do update set send_again_after = excluded.send_again_after`;
  return { notice: line("settingsSaved") };
}

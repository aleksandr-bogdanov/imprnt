import { RESEND_OFFERS, suggested } from "../settings/amounts.ts";
import { unitOf } from "../units.ts";
import { SLOT_ABOUTS, SLOT_LABELS, SLOT_RANGES, type MachineSlots, type Read } from "../../settings/settings.ts";
import type { Page } from "../html.ts";
import { updateOf, type MachineCard, type Pressed } from "../machines.ts";
import { SLOT_KEYS, SLOT_UNITS, slotValue, slotsLines, type Kept, type SlotsData } from "../slots.ts";
import { ln, press, sd } from "./kit.ts";
import type { Form, Input, MachineRow, MachinesView } from "./types.ts";

// Settings' Machines tab as data (IH14 IH21 IH22 IH29 IH30 IH32 IH33 BD50 BD51 SL10 SL12 SL28): the same cards, the same
// presses with the same fields, and each machine's working chats as a form a program applies as it changes, with the
// settings version it was read with (BD46).

const number = (page: Page, key: keyof MachineSlots | "sendAgain", value: string): Input => {
  const r = key === "sendAgain" ? { min: 1, max: 3600 } : SLOT_RANGES[key];
  const about = key === "sendAgain" ? "statusSendAgainHint" : SLOT_ABOUTS[key];
  return {
    id: key, name: key, label: ln(page, key === "sendAgain" ? "machineSendAgain" : SLOT_LABELS[key]), kind: "number", value: [value],
    ...unitOf(page, key === "sendAgain" ? "unitSeconds" : SLOT_UNITS[key]), ...(key === "sendAgain" ? { measure: "seconds" as const, suggestions: suggested(RESEND_OFFERS) } : {}), min: r.min, max: r.max, ...(about ? { help: ln(page, about) } : {}),
  };
};

/** A machine's working chats: its numbers as the settings hold them, the number that fits with Use, and a save held back. */
function slotsOf(page: Page, read: Read, c: MachineCard, d: SlotsData, kept: Kept | undefined): NonNullable<MachineRow["slots"]> {
  const machine = c.row.machine;
  const lines = slotsLines(page, d, c.row.name);
  const form: Form = {
    id: `slots:${machine}`, title: c.row.name, apply: true, version: read.version,
    inputs: [...SLOT_KEYS.map((k) => number(page, k, slotValue(d, k))), number(page, "sendAgain", slotValue(d, "sendAgain"))],
    submit: press("save", ln(page, "settingsSave"), "/machines/slots", { machine, version: read.version }),
  };
  const held = kept?.machine === machine && kept.fits !== undefined ? kept : undefined;
  return {
    form, max: d.set.maxWorking, held: d.held, heldLine: lines.held, recommendedLines: lines.recommended, ...(lines.below ? { below: lines.below } : {}),
    ...(d.rec ? { recommended: d.rec.fits, use: press("use", ln(page, "buttonUseSlots", { fits: d.rec.fits }), "/machines/slots-use", { machine, fits: d.rec.fits, version: read.version }) } : {}),
    ...(held ? {
      anyway: {
        line: ln(page, "slotsAbove", { fits: held.fits! }),
        control: press("anyway", ln(page, "buttonSaveAnyway"), "/machines/slots", { machine, version: held.version, anyway: "1", ...held.typed }),
      },
    } : {}),
  };
}

function machineOf(page: Page, read: Read, c: MachineCard, slots: SlotsData | undefined, pressed: Pressed): MachineRow {
  const r = c.row;
  const added = r.kind === "added";
  const update = updateOf(c, (one) => sd(page, one));
  const preview = pressed?.preview?.machine === r.machine ? pressed.preview : undefined;
  return {
    id: `machine:${r.machine}`, machine: r.machine, name: r.name, role: r.kind, roleLine: ln(page, added ? "machineAddedKind" : "machineMainKind"),
    version: r.version, lastSeen: c.seen.toISOString(), ...(c.older ? { older: ln(page, "settingsOlderCopy", { machine: r.name }) } : {}),
    ...(update ? { update: { state: update.state, line: update.line, controls: update.retry ? [press("retry", ln(page, "updateRetry"), "/machines/update", { machine: r.machine })] : [] } } : {}),
    rename: {
      id: `name:${r.machine}`, title: ln(page, "machineEditName"),
      inputs: [{ id: "name", name: "name", label: ln(page, "machineNameLabel"), kind: "text", value: [r.name] }],
      submit: press("rename", ln(page, "machineRename"), "/machines/name", { machine: r.machine }),
    },
    ...(slots ? { slots: slotsOf(page, read, c, slots, pressed?.kept) } : {}),
    // Retiring is for good, so it asks first; Retire as lost first shows what is lost (IH30 IH33).
    ...(added ? {
      retire: {
        about: ln(page, c.gone ? "retireGoneAbout" : "retireChoicesAbout"),
        controls: [
          c.gone ? press("gone-preview", ln(page, "goneButton"), "/machines/gone-preview", { machine: r.machine }, "quiet") : press("gone", ln(page, "goneSay"), "/machines/gone", { machine: r.machine }, "quiet"),
          press("retire", ln(page, "retireButton"), "/machines/retire", { machine: r.machine }, "danger", { confirm: ln(page, "confirmRetire", { machine: r.name }) }),
        ],
        ...(preview ? { preview: { line: preview.text, control: press("retire-gone", ln(page, "goneButton"), "/machines/retire-gone", { machine: r.machine }, "danger") } } : {}),
      },
    } : {}),
  };
}

/** The tab as data, from the same cards the page draws; `slots` for each joined machine. Undefined cards: the store did not answer. */
export function machinesView(page: Page, read: Read, cards: MachineCard[] | undefined, slots: Map<string, SlotsData>, pressed: Pressed = null): MachinesView {
  const base = { type: "machines" as const, path: "/settings/machines", title: ln(page, "settingsGroupMachines"), zoneLine: ln(page, "timesAre", { zone: page.zone }), joinsTitle: ln(page, "machineJoinRequests") };
  if (cards === undefined) return { ...base, complete: false, unread: ln(page, "storeUnreadable"), machines: [], joins: [] };
  const available = cards.find((c) => c.available)?.available;
  const asking = cards.filter((c) => c.row.state === "asking");
  return {
    ...base, complete: true,
    ...(available ? { update: { version: available, line: ln(page, "updateAvailable", { version: available }),
      control: press("update", ln(page, "updateButton"), "/machines/update", { version: available }, "default", { confirm: ln(page, "confirmUpdate", { version: available }) }) } } : {}),
    machines: cards.filter((c) => c.row.state !== "asking").map((c) => machineOf(page, read, c, slots.get(c.row.machine), pressed)),
    ...(asking.length ? {} : { joinsEmpty: ln(page, "machineJoinNone") }),
    joins: asking.map((c) => ({
      id: `join:${c.row.machine}`, machine: c.row.machine, title: ln(page, "machineWantsToJoin", { machine: c.row.machine }), askedAt: c.row.asked_at ? new Date(c.row.asked_at).toISOString() : null,
      form: {
        id: `join:${c.row.machine}`, title: ln(page, "machineWantsToJoin", { machine: c.row.machine }),
        inputs: [{ id: "name", name: "name", label: ln(page, "machineNameLabel"), kind: "text", value: [c.row.machine] }],
        submit: press("yes", ln(page, "machineYes"), "/machines/yes", { machine: c.row.machine, request: c.row.request_id }),
      },
      remove: press("remove", ln(page, "machineRemovePending"), "/machines/remove-pending", { machine: c.row.machine, request: c.row.request_id }, "quiet", { confirm: ln(page, "confirmRemovePending", { machine: c.row.machine }) }),
    })),
  };
}

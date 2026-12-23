import type { LineKey } from "../text/catalog.ts";
import { t, type Page } from "./html.ts";
import { ln } from "./api/parts.ts";

// The word beside a number, on the page and in the API: singular beside 1, plural beside anything else. A word with one
// form, such as MB or percent, has no entry.

const ONE: Partial<Record<LineKey, LineKey>> = {
  unitSeconds: "unitSecond", unitMinutes: "unitMinute", unitHours: "unitHour", unitDays: "unitDay", unitYears: "unitYear", unitTokens: "unitToken",
  unitCharacters: "unitCharacter", unitTries: "unitTry", unitTimes: "unitTime", unitFailures: "unitFailure", unitMessages: "unitMessage", unitSeats: "unitSeat",
  unitCopies: "unitCopy", unitChats: "unitChat",
};

/** The unit's line for a value: its singular beside 1. */
export const unitFor = (unit: LineKey, value: string | number): LineKey => String(value) === "1" ? ONE[unit] ?? unit : unit;

/** The unit beside a field of the page; its script words it again as the number changes. */
export const unitSpan = (page: Page, unit: LineKey, value: string | number): string =>
  `<span class="unit"${ONE[unit] ? ` data-one="${t(page, ONE[unit])}" data-many="${t(page, unit)}"` : ""}>${t(page, unitFor(unit, value))}</span>`;

/** The unit of an API input, with its singular where it has one. */
export const unitOf = (page: Page, unit: LineKey): { unit: string; unitOne?: string } => ({ unit: ln(page, unit), ...(ONE[unit] ? { unitOne: ln(page, ONE[unit]) } : {}) });

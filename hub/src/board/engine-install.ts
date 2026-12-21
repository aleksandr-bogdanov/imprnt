import type { SQL } from "bun";
import { ENGINE_NAMES, type Engine } from "../engines/presets.ts";
import { oldestTried } from "../engines/programs.ts";
import type { EngineState } from "../engines/install.ts";
import type { LineKey } from "../text/catalog.ts";
import { esc, t, type Page } from "./html.ts";

export interface EngineConfirmation { machine: string; engine: string }

/** One joined machine's state for an engine, where a person may need to act: unknown, asked, running, or a problem to install over. */
export interface Offer {
  machine: string; name: string; engine: Engine; state: "unknown" | "asked" | "running" | "missing";
  /** The problem's line, for a machine whose engine is missing, old, unread or failed to install. */
  what?: LineKey;
  /** Install was pressed: its question waits for a yes. */
  asked: boolean;
}

/** Availability sits beside every preset that needs the program, separately for each joined machine (IH16). */
export async function engineOfferData(sql: SQL, engines: Engine[], confirm?: EngineConfirmation): Promise<Partial<Record<Engine, Offer[]>>> {
  const rows = await sql`select m.machine, m.name, e.engine, e.problem, e.installing from machines m
    left join engine_programs e on e.machine = m.machine where m.state = 'joined' order by m.name` as (Omit<EngineState, "engine"> & { engine: Engine | null; name: string })[];
  const machines = [...new Map(rows.map(r => [r.machine, r.name])).entries()];
  const offers: Partial<Record<Engine, Offer[]>> = {};
  for (const engine of engines) offers[engine] = machines.flatMap(([machine, name]): Offer[] => {
    const row = rows.find(r => r.machine === machine && r.engine === engine);
    const base = { machine, name, engine, asked: false };
    if (!row) return [{ ...base, state: "unknown" }];
    if (row.installing === "asked") return [{ ...base, state: "asked" }];
    if (row.installing === "running") return [{ ...base, state: "running" }];
    if (!row.problem) return [];
    const what = row.installing === "failed" ? "engineInstallFailed" : row.problem === "engine-missing" ? "engineMissingWhat" : row.problem === "engine-old" ? "engineInstallOld" : "engineUnreadWhat";
    return [{ ...base, state: "missing", what, asked: confirm?.machine === machine && confirm.engine === engine }];
  });
  return offers;
}

/** An offer's words: what is wrong, or that it was not checked yet, waits, or runs. */
export const offerLine = (page: Page, o: Offer): string => t(page, o.what ?? (o.state === "unknown" ? "engineInstallUnknown" : o.state === "asked" ? "engineInstallWaiting" : "engineInstallRunning"), offerSlots(page, o));
export const offerSlots = (page: Page, o: Offer) => ({ program: t(page, ENGINE_NAMES[o.engine]), machine: o.name, version: oldestTried(o.engine) });

/** The offers drawn beside each preset of their engine. */
export function offersHtml(page: Page, data: Partial<Record<Engine, Offer[]>>): Partial<Record<Engine, string>> {
  return Object.fromEntries(Object.entries(data).map(([engine, list]) => [engine, list!.map((o) => {
    if (o.state === "unknown") return `<p class="hint">${offerLine(page, o)}</p>`;
    if (o.state === "asked") return `<p class="note">${offerLine(page, o)}</p>`;
    if (o.state === "running") return `<p class="note"><span class="working">${offerLine(page, o)}</span></p>`;
    const hidden = `<input type="hidden" name="machine" value="${esc(o.machine)}"><input type="hidden" name="engine" value="${o.engine}">`;
    // The answer comes back to the setup the press was on, in Agents.
    const press = (answer: string, key: LineKey) => `<button name="answer" value="${answer}" formaction="/engine-install#engine-${o.engine}">${t(page, key)}</button>`;
    return `<div class="note"><p>${offerLine(page, o)}</p><form method="post" action="/engine-install">${hidden}` +
      (o.asked ? `<p>${t(page, "engineInstallConfirm", offerSlots(page, o))}</p><div class="actions">${press("yes", "engineInstallYes")}${press("no", "engineInstallNo")}</div>`
        : `<div class="actions">${press("preview", "engineInstallButton")}</div>`) + `</form></div>`;
  }).join("")]));
}

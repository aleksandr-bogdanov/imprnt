import type { SQL } from "bun";
import { ENGINE_NAMES, type Engine } from "../engines/presets.ts";
import { oldestTried } from "../engines/programs.ts";
import type { EngineState } from "../engines/install.ts";
import { esc, t, type Page } from "./html.ts";

export interface EngineConfirmation { machine: string; engine: string }

/** Availability sits beside every preset that needs the program, separately for each joined machine (IH16). */
export async function engineOffers(sql: SQL, page: Page, engines: Engine[], confirm?: EngineConfirmation): Promise<Partial<Record<Engine, string>>> {
  const rows = await sql`select m.machine, m.name, e.engine, e.problem, e.installing from machines m
    left join engine_programs e on e.machine = m.machine where m.state = 'joined' order by m.name` as (Omit<EngineState, "engine"> & { engine: Engine | null; name: string })[];
  const machines = [...new Map(rows.map(r => [r.machine, r.name])).entries()];
  const offers: Partial<Record<Engine, string>> = {};
  for (const engine of engines) offers[engine] = machines.map(([machine, name]) => {
    const row = rows.find(r => r.machine === machine && r.engine === engine);
    const slots = { program: t(page, ENGINE_NAMES[engine]), machine: name, version: oldestTried(engine) };
    if (!row) return `<p>${t(page, "engineInstallUnknown", slots)}</p>`;
    if (row.installing === "asked" || row.installing === "running") return `<p>${t(page, row.installing === "asked" ? "engineInstallWaiting" : "engineInstallRunning", slots)}</p>`;
    if (!row.problem) return "";
    const hidden = `<input type="hidden" name="machine" value="${esc(machine)}"><input type="hidden" name="engine" value="${engine}">`;
    const preview = confirm?.machine === machine && confirm.engine === engine;
    const message = row.installing === "failed" ? "engineInstallFailed" : row.problem === "engine-missing" ? "engineMissingWhat" : row.problem === "engine-old" ? "engineInstallOld" : "engineUnreadWhat";
    return `<p>${t(page, message, slots)}</p><form method="post" action="/engine-install">${hidden}` +
      (preview ? `<p>${t(page, "engineInstallConfirm", slots)}</p><button name="answer" value="yes">${t(page, "engineInstallYes")}</button> <button name="answer" value="no">${t(page, "engineInstallNo")}</button>`
        : `<button name="answer" value="preview">${t(page, "engineInstallButton")}</button>`) + `</form>`;
  }).join("");
  return offers;
}

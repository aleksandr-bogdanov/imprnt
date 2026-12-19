// `imprnt hub services [start|stop|restart <part>] --json` (MA20): this machine's Hub programs and logs, as JSON for
// the Mac app. It uses the Hub's own service manager and helper, never asks for a password, and refuses a change
// whole, before it changes anything, where a part is not registered or the helper would need an administrator.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { HubError } from "./errors.ts";
import type { Home } from "./home.ts";
import { joinedTo, thisMachine } from "./machines/joined.ts";
import { wantedParts } from "./repair/observe.ts";
import { ServiceError, type Part, type Services } from "./services.ts";
import { line, type LineKey } from "./text/catalog.ts";

export interface ServicesAnswer {
  hub: boolean;
  kind?: "main" | "added";
  machine?: string;
  ok?: boolean;
  said?: string;
  parts: { part: Part; label: string; running: boolean; line: string }[];
  logs: { part: string; path: string }[];
}

export interface MacAppDeps {
  home: Home;
  /** The machine's service manager, made only where the Hub has a home. */
  services: () => Services;
  /** Whether the Hub's helper is in place, where the service manager needs one to change anything. */
  helper: () => boolean;
}

const LABELS: Record<Part, LineKey> = { database: "macPartDatabase", board: "macPartBoard", chats: "macPartChats", repair: "macPartRepair" };

/** The answer to `imprnt hub services`: what this machine runs, and the change asked, done or refused whole. */
export async function hubServices(d: MacAppDeps, args: string[]): Promise<ServicesAnswer> {
  const words = args.filter((a) => a !== "--json");
  // An installed Hub has its settings, or, on an added machine, the household it joined; a bare folder is no install.
  if (!existsSync(d.home.settings) && !joinedTo(d.home)) return { hub: false, said: line("macNoHub"), parts: [], logs: [] };
  const services = d.services();
  const parts = wantedParts(d.home);
  const [change, part] = words as [string | undefined, string | undefined];
  let outcome: { ok?: boolean; said?: string } = {};
  if (change !== undefined) {
    if (!["start", "stop", "restart"].includes(change) || (change === "restart") !== (part !== undefined) || words.length > (part ? 2 : 1)) {
      throw new HubError("BAD_ARGUMENTS", line("badArgument", { word: words.at(-1)!, command: "services" }));
    }
    if (part !== undefined && !parts.includes(part as Part)) {
      throw new HubError("BAD_ARGUMENTS", line("macNotAPart", { part, parts: parts.join(", ") }));
    }
    outcome = await changeParts(services, d.helper, parts, change, part as Part | undefined);
  }
  const shown = await Promise.all(parts.map(async (p) => {
    const running = await services.running(p);
    const label = line(LABELS[p]);
    return { part: p, label, running, line: line(running ? "macProgramRunning" : "macProgramStopped", { program: label }) };
  }));
  const logs = ["hub", ...parts.filter((p) => p !== "repair"), "repair"].map((p) => ({ part: p, path: join(d.home.logs, `${p}.log`) }))
    .filter((l) => existsSync(l.path));
  return { hub: true, kind: joinedTo(d.home) ? "added" : "main", machine: thisMachine(d.home), ...outcome, parts: shown, logs };
}

/**
 * Starts in the order the machine needs its parts, repair last; stops repair first, so nothing starts the others again
 * (SR04); restarts one running part. Checked whole first: every part registered and the helper there, or nothing is
 * changed. Every helper call rests on the one grant the helper's setup wrote for all of them, so the first call that
 * goes through stands for the rest; sudo has no way to ask about a call without making it.
 */
async function changeParts(services: Services, helper: () => boolean, parts: Part[], change: string, part?: Part): Promise<{ ok: boolean; said?: string }> {
  // A stopped part is started with the Hub, never alone: Self-repair started by itself would start the others again.
  if (part && !(await services.running(part))) return { ok: false, said: line("macNotRunning", { program: line(LABELS[part]) }) };
  for (const p of parts) if (services.registered && !(await services.registered(p))) return refused();
  if (!helper()) return refused();
  const startOrder = [...parts.filter((p) => p !== "repair"), ...parts.filter((p) => p === "repair")];
  const stopOrder = [...parts.filter((p) => p === "repair"), ...parts.filter((p) => p !== "repair").reverse()];
  try {
    if (change === "start") for (const p of startOrder) await services.start(p);
    else if (change === "stop") for (const p of stopOrder) await services.stop(p);
    else { await services.stop(part!); await services.start(part!); }
    return { ok: true };
  } catch (e) {
    if (e instanceof ServiceError && e.said.key === "repairCauseHelperRefused") return refused();
    if (e instanceof HubError) return { ok: false, said: e.line };
    throw e;
  }
}

/** Where the helper would need an administrator: the one line, and nothing changed. */
const refused = () => ({ ok: false, said: line("macHelperNeedsAdmin") });

import { rmSync } from "node:fs";
import { asJob } from "../chat/jobs.ts";
import { eraseSession } from "../chat/lifecycle.ts";
import type { ChatRow } from "../chat/posts.ts";
import { runTurn } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { findPreset, presetFor, presetId } from "../engines/presets.ts";
import { vaultPath } from "../home.ts";
import { gated, waitCause, withLogin, type Admitted } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import type { Said } from "../store/store.ts";
import type { RunDeps } from "./plugin.ts";

// A plugin asks a model (PG11): one run with no tool of any kind, through the gate every engine run passes, on the plan
// or key the person's chats use.

type ModelDeps = Pick<RunDeps, "sql" | "home" | "clock" | "machine" | "turn"> & { signal?: AbortSignal };

/** The setup that answers for a person: the preset named, else their own default; null when there is none. */
export function modelFor(d: Pick<RunDeps, "home">, person: number, preset: string | null = null): Admitted | null {
  const a = readSettings(d.home.settings).agents;
  const found = (preset ? findPreset(a, preset) : undefined) ?? presetFor(a, String(person))?.preset;
  if (!found) return null;
  const setup = { id: presetId(found), base: found, preset: found, model: found.model };
  return withLogin(a, setup, setup, String(person));
}

/** What keeps a run from its answer: it may not run now, with the reason where there is one, or this very prompt made it fail. */
export type NoAnswer = { waits: Said | null } | { failed: string };

/** One run and its answer, as a job of a chat. The engine's own record of the talk goes as it ends, since it may hold words from outside. */
export async function askModel(d: ModelDeps, chat: ChatRow, setup: Admitted, prompt: string, label: string): Promise<string | NoAnswer> {
  const stop = new AbortController();
  const end = () => stop.abort();
  d.signal?.addEventListener("abort", end, { once: true });
  const { preset } = setup;
  let folder: string | null = null;
  try {
    const ran = await gated({ sql: d.sql, clock: d.clock, machine: d.machine, home: d.home }, setup, "plugin", async (pass) => {
      const job = await asJob(d.sql, { chat: chat.id, kind: "plugin", label, machine: d.machine, at: d.clock.now(), engine: preset.engine, login: setup.login ?? null }, stop, async (_c, id) => {
        if (!(await pass())) return undefined;
        return await runTurn(d.turn, { preset, model: setup.model, prompt, person: String(chat.person), vault: vaultPath(d.home, Number(chat.person)), session: null, readOnly: true, readsFor: chat.id, job: id, signal: stop.signal, ...(setup.login ? { login: setup.login } : {}) }, DRIVERS[preset.engine], undefined, (f) => { folder = f; });
      }, () => d.clock.now());
      return job?.done;
    }, (r) => r);
    const r = ran?.done;
    if (r?.session) await eraseSession(d.home, preset.engine, r.session, { programs: d.turn.programs, clock: d.clock });
    if (r?.ended === "answered") return r.text;
    const waits = await waitCause(d.sql, readSettings(d.home.settings), chat, d.clock.now(), "plugin", setup);
    // It ran and ended with no answer, and nothing holds its engine: that is about this one prompt.
    return !waits && r && ["failed", "timeout", "closed"].includes(r.ended) ? { failed: r.reason ?? r.ended } : { waits };
  } finally {
    d.signal?.removeEventListener("abort", end);
    if (folder) rmSync(folder, { recursive: true, force: true });
  }
}

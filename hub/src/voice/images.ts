import { asJob } from "../chat/jobs.ts";
import { slotRules, takeSlot } from "../slots/slots.ts";
import { priceOn } from "../logins/cost.ts";
import { admit, gated, withLogin, isBackground } from "../logins/state.ts";
import { readSettings } from "../settings/settings.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { ChatRow } from "../chat/posts.ts";
import { runTurn, type TurnDeps } from "../engines/driver.ts";
import { DRIVERS } from "../engines/engines.ts";
import { findPreset, presetNamedBy, presetId, type Agents, type Preset } from "../engines/presets.ts";
import { personFolder } from "../home.ts";
import type { Settings } from "../settings/settings.ts";
import { line, type Line } from "../text/catalog.ts";
import { refusedEffort } from "../engines/efforts.ts";

// Photos for a chat whose model cannot see images (VN20): the Image reader, an agent setup whose model can, reads the
// photo in a one-off turn of its own through the engine driver, and the chat's agent gets its description beside the
// photo's place. A chat whose model sees images gets the photo as a file, as any file.

/**
 * The image reader: the setup the setting names, by its words or its ID, which must be there and see images, else why
 * it cannot read. Available plans cost zero; keys use a 3:1 input/output mix, with unpriced readers last.
 */
export function imageReader(agents: Agents, s: Settings, at = new Date()): Preset | Line | null {
  if (!s.imageReader) {
    const candidates = agents.presets.filter((p) => p.images === true);
    const cost = (p: Preset) => {
      if (p.pays === "plan") return 0;
      const price = priceOn(agents.prices, p.model, at);
      return price ? (3 * price.input + price.output) / 4 : Infinity;
    };
    return candidates.sort((a, b) => cost(a) - cost(b))[0] ?? null;
  }
  const found = presetNamedBy(agents, s.imageReader);
  const named = findPreset(agents, s.imageReader) ?? ("preset" in found ? found.preset : null);
  if (!named) return line("readerUnknown", { reader: s.imageReader });
  return named.images === true ? named : line("readerNoImages", { reader: s.imageReader });
}

/** Default choice uses the person's actual plan room and credential availability. Explicit choices wait on their own gate. */
export async function photoReader(turn: TurnDeps, chat: ChatRow, s: Settings, kind: string): Promise<Preset | Line | null> {
  const agents = readSettings(turn.home.settings).agents;
  const at = turn.clock.now();
  if (s.imageReader) return imageReader(agents, s, at);
  const available: Preset[] = [];
  for (const p of agents.presets.filter((p) => p.images)) {
    const setup = { id: presetId(p), base: p, preset: p, model: p.model };
    const chosen = withLogin(agents, setup, setup, String(chat.person));
    if (await admit({ ...turn, machine: chat.machine }, chosen, kind, "look")) available.push(p);
  }
  // With every reader held, retain the waiting behavior rather than failing the photo.
  return imageReader(available.length ? { ...agents, presets: available } : agents, s, at);
}

/** The Board's warning of a chat's image reader whose effort was refused, apart from the chat's own setup's. */
export const readerSubject = (chat: number | string) => `reader:${chat}`;

/**
 * What the reader says the photo shows; or why it could not: its turn failed, was refused or said nothing; or that it
 * was stopped. The turn is recorded under the chat it reads for, so a delete finds it and its session, and it gets no
 * chat tool: it only reads, so nothing that asks the person or sends anything (VN20 CH23).
 */
export async function describePhoto(turn: TurnDeps, reader: Preset, chat: ChatRow, path: string, signal: AbortSignal, job: number, kind: string, message: number): Promise<{ text: string; held?: true } | { failed: string } | { stopped: true } | { held: true; effort?: Line }> {
  let dir: string | null = null;
  try {
    const setup = { id: presetId(reader), base: reader, preset: reader, model: reader.model };
    const chosen = withLogin(readSettings(turn.home.settings).agents, setup, setup, String(chat.person));
    const stop = new AbortController();
    const reading = AbortSignal.any([signal, stop.signal]);
    const parent = (await turn.sql`select slot from jobs where id = ${job}`)[0];
    // The main engine has not started yet. Its shared slot is available to this separate reader job.
    if (parent?.slot === "shared") await turn.sql`update jobs set slot = null where id = ${job} and pid is null`;
    const ran = await gated({ ...turn, machine: chat.machine }, chosen, kind, async (pass) => {
      const admitted = await asJob(turn.sql, { chat: chat.id, kind: "image", label: line("jobTurn"), machine: chat.machine, at: turn.clock.now(),
        engine: reader.engine, login: chosen.login ?? null, waiter: { message, person: !isBackground(kind), since: turn.clock.now() } }, stop, async (_chat, readerJob) => {
        if (!(await pass()) || reading.aborted) return undefined;
        return await runTurn(turn, {
          preset: reader, prompt: line("readerPrompt", { path }), person: String(chat.person), vault: join(personFolder(turn.home, chat.person), "vault"), session: null,
          bare: true, readsFor: chat.id, readsMessage: message, signal: reading, job: readerJob, ...(chosen.login ? { login: chosen.login } : {}),
        }, DRIVERS[reader.engine], undefined, (d) => { dir = d; });
      }, () => turn.clock.now());
      return admitted?.done;
      // Its refused effort holds the message with the reader's own mark, which the chat's card reads.
    }, (r) => r, false);
    if (reading.aborted) return { stopped: true };
    // An effort the reader's model does not take holds the message with its fix, from the first refusal on, and its
    // engine is not started again until the reader's setup changes (EN25 MS25).
    const effort = await refusedEffort(turn.sql, reader, reader.model, chat.machine);
    if (effort) return { held: true, effort };
    if (!ran || ran.refused) return { held: true };
    const r = ran.done;
    if (!r) return { held: true };
    if (r.ended === "stopped" || signal.aborted) return { stopped: true };
    if (r.ended === "answered" && r.text.trim()) {
      if (parent?.slot === "shared") {
        const rules = slotRules(chat.machine);
        const slot = rules && await turn.sql.begin(async (tx) => {
          const slot = await takeSlot(tx, { chat: chat.id, machine: chat.machine, kind: "turn", at: turn.clock.now(), waiter: { message, person: !isBackground(kind), since: turn.clock.now() } }, rules);
          if (slot !== "full") await tx`update jobs set slot = ${slot} where id = ${job}`;
          return slot;
        });
        if (slot === "full") return { text: r.text.trim(), held: true };
      }
      return { text: r.text.trim() };
    }
    return { failed: r.ended === "answered" ? line("readerNothing") : r.reason ?? line("turnClosed") };
  } finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
}

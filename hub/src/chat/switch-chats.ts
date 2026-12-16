import type { SQL } from "bun";
import { findPreset, modelsOf, presetId, type Agents } from "../engines/presets.ts";
import { request } from "./lifecycle.ts";
import { cannotRun, machines, resolveChange, type Asked } from "./setup.ts";

// Many chats moved to a preset by one press on the Board, each by the same change its own page asks (EN15 EN22): it
// waits for a running turn, and another engine goes on from a handover.

type Row = { id: number; person: number; machine: string; preset: string | null; model: string | null; effort: string | null; engine: string | null; fallback: string | null };

/** Asks every open chat not on this preset to change to it. `cannot` counts those whose machine has no login for it. */
export async function switchChats(sql: SQL, a: Agents, to: string, at: Date): Promise<{ asked: number; cannot: number }> {
  const preset = findPreset(a, to);
  if (!preset) return { asked: 0, cannot: 0 };
  const logins = new Map((await machines(sql)).map((m) => [m.machine, m.logins]));
  let asked = 0;
  let cannot = 0;
  for (const c of await sql`select id, person, machine, preset, model, effort, engine, fallback from chats where state = 'open' and gone_at is null order by id` as Row[]) {
    if ("refused" in resolveChange(a, c, { preset: to })) continue;
    if (cannotRun(a, preset, c.machine, logins.get(c.machine) ?? [], String(c.person))) { cannot++; continue; }
    await request(sql, { chat: c.id, kind: "change", person: c.person, args: { preset: to }, at });
    asked++;
  }
  return { asked, cannot };
}

/** The chats of a preset whose model or effort changed follow it to its new ID, each keeping a model or effort of its own. */
export async function followPreset(sql: SQL, a: Agents, from: string, to: string, at: Date): Promise<void> {
  const preset = findPreset(a, to);
  if (!preset || presetId(preset) === from) return;
  for (const c of await sql`select id, person, model, effort from chats where preset = ${from} and state in ('open', 'archived', 'archiving') order by id` as Pick<Row, "id" | "person" | "model" | "effort">[]) {
    const args: Asked = { preset: to, ...(c.model && c.model !== preset.model && preset.models?.includes(c.model) && modelsOf(preset).includes(c.model) ? { model: c.model } : {}), ...(c.effort ? { effort: c.effort } : {}) };
    await request(sql, { chat: c.id, kind: "change", person: c.person, args: { ...args }, at });
  }
}

type Left = Pick<Row, "id" | "person" | "machine">;
const on = async (sql: SQL, preset: string) => await sql`select id, person, machine from chats where preset = ${preset} and state in ('open', 'archived', 'archiving') order by id` as Left[];

/** How many chats of a preset could not run on the household's default, whose login their machine lacks: they keep the preset from being removed (EN27). */
export async function cannotLeave(sql: SQL, a: Agents, from: string): Promise<number> {
  const to = a.household === null ? undefined : findPreset(a, a.household);
  const chats = await on(sql, from);
  if (!to) return chats.length;
  const logins = new Map((await machines(sql)).map((m) => [m.machine, m.logins]));
  return chats.filter((c) => cannotRun(a, to, c.machine, logins.get(c.machine) ?? [], String(c.person))).length;
}

/** The chats of a preset that is going, each asked to change to the one that takes its place (EN27 EN15). */
export async function leavePreset(sql: SQL, a: Agents, from: string, to: string, at: Date): Promise<void> {
  if (!findPreset(a, to)) return;
  for (const c of await on(sql, from)) await request(sql, { chat: c.id, kind: "change", person: c.person, args: { preset: to }, at });
}

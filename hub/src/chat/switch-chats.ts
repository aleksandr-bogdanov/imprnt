import type { SQL } from "bun";
import { compactionText, copyOf, DEFAULT_AGENTS, effortNamed, findPreset, parseCompaction, presetFor, presetId, type Agents, type Preset } from "../engines/presets.ts";
import { readSettings, saveAgents, underSettingsLock } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import { request } from "./lifecycle.ts";
import { cannotRun, machines, resolveChange } from "./setup.ts";

// Many chats moved to a preset by one press on the Board, each by the same change its own page asks (EN15 EN22): it
// waits for a running turn, and another engine goes on from a handover.

type Row = { id: number; person: number; machine: string; preset: string | null; engine: string | null; fallback: string | null };

/**
 * Asks every open chat not on this preset to change to it. `cannot` counts those whose machine has no login for it. A
 * chat whose default it is follows it; any other has it as its own (EN37).
 */
export async function switchChats(sql: SQL, a: Agents, to: string, at: Date): Promise<{ asked: number; cannot: number }> {
  const preset = findPreset(a, to);
  if (!preset) return { asked: 0, cannot: 0 };
  const logins = new Map((await machines(sql)).map((m) => [m.machine, m.logins]));
  let asked = 0;
  let cannot = 0;
  for (const c of await sql`select id, person, machine, preset, engine, fallback from chats where state = 'open' and gone_at is null order by id` as Row[]) {
    if ("refused" in resolveChange(a, c, { preset: to })) continue;
    if (cannotRun(a, preset, c.machine, logins.get(c.machine) ?? [], String(c.person))) { cannot++; continue; }
    const own = presetFor(a, String(c.person));
    await sql`update chats set preset_follows = ${own !== null && presetId(own.preset) === to} where id = ${c.id}`;
    await request(sql, { chat: c.id, kind: "change", person: c.person, args: { preset: to }, at });
    asked++;
  }
  return { asked, cannot };
}

/**
 * The chats that follow their default preset, each asked to change to it once it is another, as a picked change runs
 * (EN37 EN15 EN22). One whose machine cannot run the new default keeps the preset it runs as its own. A change already
 * asked to it is not asked again, so this runs after every save of the presets. A chat with no preset recorded runs its
 * default as it is.
 */
export async function followDefaults(sql: SQL, a: Agents, at: Date): Promise<void> {
  const logins = new Map((await machines(sql)).map((m) => [m.machine, m.logins]));
  for (const c of await sql`select id, person, machine, preset from chats where preset_follows and preset is not null and state in ('open', 'archived', 'archiving') order by id` as Row[]) {
    const own = presetFor(a, String(c.person));
    const to = own && presetId(own.preset);
    if (!own || !to || to === c.preset) continue;
    if ((await sql`select 1 from requests where chat = ${c.id} and kind = 'change' and state = 'open' and args->>'preset' = ${to}`).length) continue;
    if (cannotRun(a, own.preset, c.machine, logins.get(c.machine) ?? [], String(c.person))) {
      await sql`update chats set preset_follows = false where id = ${c.id}`;
      continue;
    }
    await request(sql, { chat: c.id, kind: "change", person: c.person, args: { preset: to }, at });
  }
}

/** The chats of a preset whose model, effort or compaction changed follow it to its new ID (EN04). */
export async function followPreset(sql: SQL, a: Agents, from: string, to: string, at: Date): Promise<void> {
  const preset = findPreset(a, to);
  if (!preset || presetId(preset) === from) return;
  for (const c of await sql`select id, person from chats where preset = ${from} and state in ('open', 'archived', 'archiving') order by id` as Pick<Row, "id" | "person">[]) {
    await request(sql, { chat: c.id, kind: "change", person: c.person, args: { preset: to }, at });
  }
}

type Own = { id: number; person: number; preset: string | null; model: string | null; effort: string | null; compaction: string | null };

/**
 * An older Hub's chats with a model, effort or compaction of their own, each moved to the preset that runs it whole
 * (EN36 EN03): the one with its preset's engine, provider, payer and key and that model, effort and compaction, else a
 * copy made with them. A person's default with a model of its own moves the same way, so does a change still open that
 * names a model or effort, and a preset with no time it was made is stamped now, where the 30 days of an unused one start (EN35). The presets are saved first, under the
 * settings' one lock, and the chats move only once they are: a refused save moves nothing. The conversation and its
 * session stay, under the ID they now run on, and nothing is said. It runs at each start, so a restored older store
 * moves too, and with nothing left to move it changes nothing. Last, it decides whether each chat an older Hub made
 * follows its default preset, and asks the chats that follow a default to change with it (EN37).
 */
export async function upgradePresets(sql: SQL, settingsFile: string, now: Date): Promise<void> {
  await underSettingsLock(sql, async (tx) => {
    const read = readSettings(settingsFile);
    if (read.problem || read.copy) return;
    let a = read.agents;
    const made = now.toISOString();
    const whole = (base: Preset, change: Parameters<typeof copyOf>[1]): string => {
      const copy = copyOf(base, change);
      const id = presetId(copy);
      if (!findPreset(a, id)) a = { ...a, presets: [...a.presets, copy] };
      return id;
    };
    const moves: { chat: number; to: string; was: string }[] = [];
    for (const c of await tx`select id, person, preset, model, effort, compaction from chats
                             where model is not null or effort is not null or compaction is not null order by id` as Own[]) {
      // A chat that follows its person's default moves from that preset, and is then approved on the one it moves to.
      const base = c.preset ? findPreset(a, c.preset) : presetFor(a, String(c.person))?.preset;
      // A chat whose preset is gone has nothing to move with: it waits as it did (EN12).
      if (!base) continue;
      const effort = c.effort && effortNamed(base.engine, c.effort) ? c.effort : undefined;
      const compaction = c.compaction ? parseCompaction(c.compaction) : null;
      const to = whole(base, { ...(c.model ? { model: c.model } : {}), ...(effort ? { effort } : {}), ...(compaction && "value" in compaction ? { compaction: compactionText(compaction.value) } : {}) });
      // The ID its session was recorded under, as the older Hub ran it: the preset with the chat's own effort.
      moves.push({ chat: Number(c.id), to, was: presetId(effort ? { ...base, effort } : base) });
    }
    const asks: { id: number; preset: string; fallback?: unknown }[] = [];
    for (const r of await tx`select r.id, r.args, c.person, c.preset, c.model, c.effort, c.compaction from requests r join chats c on c.id = r.chat
                             where r.kind = 'change' and r.state = 'open' and (r.args->>'model' is not null or r.args->>'effort' is not null) order by r.id` as
                             (Own & { args: { preset?: string; model?: string; effort?: string; fallback?: unknown } })[]) {
      // Asked of another preset, it was that preset with the model and effort asked; else the chat's own, keeping what it had of its own.
      const of = r.args.preset ?? r.preset;
      const base = of ? findPreset(a, of) : presetFor(a, String(r.person))?.preset;
      if (!base) continue;
      const own = r.args.preset ? {} : { model: r.model, effort: r.effort, compaction: r.compaction };
      const model = r.args.model ?? own.model ?? undefined;
      const effort = [r.args.effort, own.effort].find((e) => !!e && effortNamed(base.engine, e)) ?? undefined;
      const compaction = own.compaction ? parseCompaction(own.compaction) : null;
      asks.push({ id: Number(r.id), preset: whole(base, { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(compaction && "value" in compaction ? { compaction: compactionText(compaction.value) } : {}) }),
        ...(r.args.fallback !== undefined ? { fallback: r.args.fallback } : {}) });
    }
    const people = Object.fromEntries(Object.entries(a.people).map(([person, s]) => {
      const base = s.preset === undefined || s.model === undefined ? undefined : findPreset(a, s.preset);
      if (!base) return [person, s];
      const { model, ...own } = s;
      return [person, { ...own, preset: whole(base, { model }) }];
    }));
    // The shipped default presets stay out of the settings file, which holds only what a person set.
    const shipped = JSON.stringify(a.presets) === JSON.stringify(DEFAULT_AGENTS().presets);
    a = { ...a, people, presets: shipped ? a.presets : a.presets.map((p) => (p.madeAt === undefined ? { ...p, madeAt: made } : p)) };
    if (JSON.stringify(a) !== JSON.stringify(read.agents) && !saveAgents(settingsFile, read.version, () => ({ agents: a, said: line("settingsSaved") })).ok) return;
    for (const m of moves) {
      await tx`update chats set preset = ${m.to}, model = null, effort = null, compaction = null,
               session_preset = case when session_preset = ${m.was} then ${m.to} else session_preset end where id = ${m.chat}`;
    }
    for (const r of asks) await tx`update requests set args = ${JSON.stringify({ preset: r.preset, ...(r.fallback !== undefined ? { fallback: r.fallback } : {}) })}::text::jsonb where id = ${r.id}`;
    // A chat an older Hub made follows its default when it runs the preset its default names, or none, which it then
    // records (EN37).
    for (const c of await tx`select id, person, preset from chats where preset_follows is null` as Pick<Row, "id" | "person" | "preset">[]) {
      const own = presetFor(a, String(c.person));
      const to = own ? presetId(own.preset) : null;
      await tx`update chats set preset_follows = ${c.preset === null || c.preset === to}, preset = ${c.preset ?? to} where id = ${c.id}`;
    }
    // A default changed while the Hub was off, by hand in the settings file, moves the chats that follow it.
    await followDefaults(tx, a, now);
  });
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

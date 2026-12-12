import type { SQL } from "bun";
import { presetId, type Engine, type Preset } from "./presets.ts";
import { line, type Line } from "../text/catalog.ts";

// Every effort list and every recorded refusal belongs to the engine version that gave it, and each machine reads those
// of the version it runs: a newer version judges each effort again on its next run, and an older machine's list or
// refusal never holds a chat or refuses a save on a machine that runs another version (EN25 EN21).

/** The engine's version on a machine as its latest check read it; "" until a check read one, as for a run with no machine. */
export async function engineVersionOn(sql: SQL, machine: string | undefined, engine: Engine): Promise<string> {
  if (machine === undefined) return "";
  const [row] = await sql`select version from engine_programs where machine = ${machine} and engine = ${engine}`;
  return (row?.version as string | null | undefined) ?? "";
}

/**
 * The versions of an engine a check read on the household's joined machines: a machine without the engine, or one no
 * check read yet, runs none. Only "" when no machine has a version read, as a run there records.
 */
export async function householdVersions(sql: SQL, engine: Engine): Promise<string[]> {
  const rows = await sql`select distinct e.version from machines m join engine_programs e on e.machine = m.machine and e.engine = ${engine}
    where m.state = 'joined' and e.version is not null` as { version: string }[];
  return rows.length ? rows.map((r) => r.version) : [""];
}

async function listOf(sql: SQL, p: Pick<Preset, "engine" | "provider">, model: string, version: string): Promise<string[] | null> {
  const [row] = await sql`select efforts from model_efforts where engine = ${p.engine} and version = ${version} and provider = ${p.provider} and model = ${model}`;
  return row ? (row.efforts as string[]) : null;
}

/**
 * The efforts the engine version a machine runs listed for a model, as its runs reported them: they name the choices
 * on the Board and in a refusal's fix (EN25).
 */
export async function cachedEfforts(sql: SQL, p: Pick<Preset, "engine" | "provider">, model: string, machine: string | undefined): Promise<string[] | null> {
  return listOf(sql, p, model, await engineVersionOn(sql, machine, p.engine));
}

/**
 * An effort a setup saves that its engine's latest list for one of its models lacks: refused at the save, in the engine's
 * own terms (EN25). A chat's change is judged by the version its machine runs; a household setup, which may run on any
 * machine, only when every version the household's machines run listed efforts that lack it. With no list, the engine
 * judges the effort on a run.
 */
export async function effortUnlisted(sql: SQL, p: Pick<Preset, "engine" | "provider" | "effort">, models: string[], machine?: string): Promise<Line | null> {
  const versions = machine === undefined ? await householdVersions(sql, p.engine) : [await engineVersionOn(sql, machine, p.engine)];
  for (const model of models) {
    const lists = await Promise.all(versions.map((v) => listOf(sql, p, model, v)));
    if (lists.some((l) => l === null || l.includes(p.effort))) continue;
    const takes = [...new Set(lists.flatMap((l) => l!))];
    return line("effortNotListed", { effort: p.effort, model, efforts: takes.join(", ") });
  }
  return null;
}

/**
 * The engine's refusal of a setup's effort as a reason inside another line, for a run no message waits on (a worker's,
 * a compact's, a harvest's): what the engine takes when it listed it, and never that a message is kept (EN25).
 */
export async function effortCause(sql: SQL, p: Preset, model: string, machine: string | undefined): Promise<Line> {
  const takes = (await cachedEfforts(sql, p, model, machine))?.filter((e) => e !== p.effort);
  return takes?.length ? line("effortNotListed", { effort: p.effort, model, efforts: takes.join(", ") }) : line("turnEffort", { effort: p.effort, model });
}

/** Whether a recorded reason is the engine's refusal of an effort, whatever effort and model it names (EN25). */
export function isEffortRefusal(reason: string | null | undefined): boolean {
  if (!reason) return false;
  const [before, between, after] = String(line("turnEffort", { effort: "\u0000", model: "\u0001" })).split(/[\u0000\u0001]/);
  return reason.startsWith(before!) && reason.endsWith(after!) && reason.slice(before!.length).includes(between!);
}

export function effortFix(p: Preset, model: string, efforts?: string[] | null, keptMessage = true): Line {
  // The refused effort is never offered as its own fix, whatever an older run listed.
  const choices = efforts?.filter((e) => e !== "default" && e !== p.effort);
  const fix = choices?.length ? line("effortChoose", { efforts: choices.join(", ") })
    : efforts || p.engine === "opencode" ? line("effortDefault") : line("effortChange");
  return line(keptMessage ? "effortRepair" : "effortSetupRepair", { cause: line("turnEffort", { model, effort: p.effort }), fix });
}

/**
 * The engine's own refusal of this exact setup's effort on this model, as a turn on the version the machine runs
 * recorded it: it survives a restart, and changing the setup changes its ID (EN25). Only the engine refuses an effort;
 * its listed efforts name the fix.
 */
export async function refusedEffort(sql: SQL, p: Preset, model: string, machine: string | undefined): Promise<Line | null> {
  const version = await engineVersionOn(sql, machine, p.engine);
  const [row] = await sql`select 1 from turns where preset_id = ${presetId(p)} and model = ${model} and engine_version = ${version}
    and reason = ${String(line("turnEffort", { model, effort: p.effort }))} limit 1`;
  if (!row) return null;
  return effortFix(p, model, await listOf(sql, p, model, version));
}

import type { SQL } from "bun";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { effortUnlisted } from "../engines/efforts.ts";
import { effortNamed, ENGINE_NAMES, findPreset, modelFor, modelsOf, presetFor, presetId, presetName, type Agents, type Engine, type Preset } from "../engines/presets.ts";
import type { Home } from "../home.ts";
import { line, type Line } from "../text/catalog.ts";

// A chat's agent setup (EN09 EN12 EN15 EN17): the preset approved for it, with its model and effort, else its person's
// default. The engine it was approved on is kept with the chat, and a setup that names another engine since waits.

/** `base` is the household's preset as the settings hold it; `preset` is it with the chat's own effort, whose ID the turn records (EN04 EN05). */
export interface Setup { id: string; base: Preset; preset: Preset; model: string }

/**
 * The setup a chat runs: its own preset, model and effort, else, for a chat with none approved, its person's default;
 * null with none (EN09). An approved setup that is gone from the settings, its preset or its model, is null too: the
 * chat never falls back to another by itself (EN12).
 */
export function setupOf(a: Agents, chat: { person: number; preset: string | null; model: string | null; effort?: string | null }): Setup | null {
  if (!chat.preset) {
    const c = presetFor(a, String(chat.person));
    return c ? { id: presetId(c.preset), base: c.preset, preset: c.preset, model: c.model } : null;
  }
  const own = findPreset(a, chat.preset);
  const model = own ? modelFor(own, chat.model ?? undefined) : null;
  if (!own || model === null) return null;
  const preset = chat.effort && effortNamed(own.engine, chat.effort) ? { ...own, effort: chat.effort } : own;
  return { id: presetId(preset), base: own, preset, model };
}

/** The active fallback is the setup offered and changed at every request entry point (EN15 EN32). */
export function activeSetup(a: Agents, chat: Parameters<typeof setupOf>[1] & { fallback?: string | null }): Setup | null {
  const own = setupOf(a, chat);
  if (!own || !chat.fallback) return own;
  const p = findPreset(a, chat.fallback);
  return p ? { id: presetId(p), base: p, preset: p, model: p.model } : null;
}

/** Whether the setup approved for a chat is gone from the settings, its preset or its model (EN12). */
export const setupGone = (a: Agents, chat: Parameters<typeof setupOf>[1]): boolean => !!chat.preset && setupOf(a, chat) === null;

/** The login a person's chats run on for a plan: their own where the settings give them one, else the household's (LG02). */
export function loginOf(a: Agents, engine: Engine, person: string): string {
  return a.logins.some((l) => l.engine === engine && l.person === person) ? `person-${person}` : HOUSEHOLD_LOGIN;
}

/**
 * What a preset needs on a machine to run for a person (EN17 LG02): its plan's login there, the household's by its
 * engine and a person's own by its engine and login, or its key.
 */
export function needs(a: Agents, p: Preset, person?: string): string {
  if (p.pays === "key") return `key:${p.key}`;
  const login = person === undefined ? HOUSEHOLD_LOGIN : loginOf(a, p.engine, person);
  return login === HOUSEHOLD_LOGIN ? p.engine : `${p.engine}/${login}`;
}

/** The login a preset needs, as a person reads it. */
export function loginName(p: Preset): Line {
  if (p.pays === "key") return line("loginKey", { key: p.key ?? "" });
  return line(p.engine === "codex" ? "loginChatGpt" : "loginClaude");
}

/**
 * The logins and keys a machine holds: each plan engine with a login in its household home, each person's own login
 * by its engine and login (LG02), and each key. A plan login is held once the Hub's own records say so, a login command
 * that finished there or a real reply that worked there (LG09), or once its engine's credentials file is in its home.
 * Claude Code keeps its login in the macOS keychain, which the Hub never reads, and the file only where there is none
 * (Claude Code docs, Authentication), so the file is never required.
 */
export async function loginsHere(home: Home, sql: SQL, machine: string): Promise<string[]> {
  const out = new Set<string>();
  const name = (engine: string, login: string) => (login === HOUSEHOLD_LOGIN ? engine : `${engine}/${login}`);
  const files: Partial<Record<Engine, string>> = { "claude-code": ".credentials.json", codex: "auth.json" };
  for (const [engine, file] of Object.entries(files) as [Engine, string][]) {
    const dir = join(home.engines, engine);
    for (const login of existsSync(dir) ? readdirSync(dir).sort() : []) {
      if (/^[A-Za-z0-9_-]+$/.test(login) && existsSync(join(engineHome(home, engine, login), file))) out.add(name(engine, login));
    }
  }
  const recorded = await sql`select engine, login from plan_logins where machine = ${machine} and state = 'done'
                             union select provider, login from logins where machine = ${machine} and worked and provider in ('claude-code', 'codex')` as { engine: string; login: string }[];
  for (const r of recorded) out.add(name(r.engine, r.login));
  const logins = [...out].sort();
  if (existsSync(home.keys)) for (const k of readdirSync(home.keys)) logins.push(`key:${k}`);
  return logins;
}

/** The machines the household's chats run on, each with the logins it holds, as each one's chats last said. */
export async function machines(sql: SQL): Promise<{ machine: string; at: Date; logins: string[] }[]> {
  // A retired machine runs no chat any more (IH31).
  return await sql`select machine, at, logins from in_touch where retired_gone_at is null order by machine` as { machine: string; at: Date; logins: string[] }[];
}

/** Why a preset cannot run on a machine for a person, naming what can (EN17 LG02), or null when it can. */
export function cannotRun(a: Agents, p: Preset, machine: string, logins: string[], person?: string): Line | null {
  if (logins.includes(needs(a, p, person))) return null;
  const can = a.presets.filter((x) => logins.includes(needs(a, x, person))).map(presetName);
  return line("presetCannotRun", { preset: presetName(p), machine, login: loginName(p), presets: can.join(", ") || line("presetNoneRuns") });
}

/** The engine a setup names, as a person reads it. */
export const engineName = (e: string): Line => line(ENGINE_NAMES[e as Engine] ?? "engineClaude");

/** What a change asks: another preset, another model, another effort, as a chat's Board page or the chat's agent asks it. */
export interface Change { preset?: Preset; model?: string; effort?: string }

export type Changed = { refused: Line } | { base: Preset; preset: Preset; model: string; parts: Line[]; engine: boolean };

/**
 * A change of a chat's setup (EN15): a model its preset offers, an effort its engine takes, or another preset. The
 * effort makes the preset another one with that effort, whose ID follows from it (EN04). An engine change is said, so
 * its caller runs the steps of a handover first (EN22).
 */
export function changeOf(now: Setup | null, c: Change, approvedEngine: string | null = null): Changed {
  // A chat whose approved setup is gone changes to a whole new one, named on its Board page (BD54).
  const base = c.preset ?? now?.base;
  if (!base) return { refused: line("presetGone") };
  let preset = c.preset ?? now!.preset;
  let model = c.model ?? (c.preset ? c.preset.model : now!.model);
  const parts: Line[] = [];
  if (c.effort !== undefined && c.effort !== preset.effort) {
    if (!effortNamed(preset.engine, c.effort)) return { refused: line("whyEffortName") };
    preset = { ...preset, effort: c.effort };
  }
  if (modelFor(preset, model) === null) return { refused: line("reasonModelNotOffered", { model, models: modelsOf(preset).join(", ") }) };
  const engine = preset.engine !== (now?.preset.engine ?? approvedEngine ?? preset.engine);
  if (engine) parts.push(line("partEngine", { engine: engineName(preset.engine), model, effort: preset.effort }));
  else {
    if (model !== now?.model) parts.push(line("partModel", { model }));
    if (preset.effort !== now?.preset.effort) parts.push(line("partEffort", { effort: preset.effort }));
    if (presetId(preset) !== now?.id && !parts.length) parts.push(line("partModel", { model }));
  }
  if (!parts.length) return { refused: line("reasonNoChange") };
  return { base, preset, model, parts, engine };
}

/** What a person asked to change of a chat's setup, and only that: a preset by its ID, a model, an effort (EN15). */
export interface Asked { preset?: string; model?: string; effort?: string }

/** A change worked out: the setup the chat goes to, what changes as a person reads it, and whether its engine changes. */
export interface Resolved { to: { preset: string; id: string; model: string; effort: string | null; engine: string }; parts: string; engine: boolean }

/** An effort a chat's change names that the latest list for the model of the engine version its machine runs lacks, refused as the change is asked (EN25). */
export async function setupEffortUnlisted(sql: SQL, a: Agents, c: Resolved, machine: string): Promise<Line | null> {
  const base = findPreset(a, c.to.preset);
  return base ? await effortUnlisted(sql, { ...base, effort: c.to.effort ?? base.effort }, [c.to.model], machine) : null;
}

/**
 * A change asked, worked out against the chat's setup as it is now: when the person asks, to answer them, and again
 * when the change runs, after any change asked before it, so whether the engine changes and where the chat goes are
 * never taken from an older setup (EN15 EN22).
 */
export function resolveChange(a: Agents, chat: { person: number; preset: string | null; model: string | null; effort?: string | null; engine: string | null; fallback?: string | null }, asked: Asked): Resolved | { refused: Line } {
  let preset: Preset | undefined;
  if (asked.preset) {
    preset = findPreset(a, asked.preset) ?? undefined;
    if (!preset) return { refused: line("presetGone") };
  }
  const c = changeOf(activeSetup(a, chat), { ...(preset ? { preset } : {}), ...(asked.model ? { model: asked.model } : {}), ...(asked.effort ? { effort: asked.effort } : {}) }, chat.engine);
  if ("refused" in c) return c;
  return { to: { preset: presetId(c.base), id: presetId(c.preset), model: c.model, effort: c.preset.effort === c.base.effort ? null : c.preset.effort, engine: c.preset.engine }, parts: c.parts.join(" · "), engine: c.engine };
}


import type { SQL } from "bun";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { engineHome, HOUSEHOLD_LOGIN } from "../engines/driver.ts";
import { effortUnlisted } from "../engines/efforts.ts";
import { ENGINE_NAMES, findPreset, modelFor, presetFor, presetId, presetName, type Agents, type Engine, type Preset } from "../engines/presets.ts";
import type { Home } from "../home.ts";
import { line, type Line } from "../text/catalog.ts";

// A chat's agent setup (EN09 EN12 EN15 EN17): the preset approved for it, whole, else its person's default. A chat has
// no model, effort or compaction of its own (EN03). The engine it was approved on is kept with the chat, and a setup
// that names another engine since waits.

/** The preset a chat runs and its ID, which the turn records (EN04 EN05); for a chat `base` and `preset` are the same preset. */
export interface Setup { id: string; base: Preset; preset: Preset; model: string }

const whole = (p: Preset): Setup => ({ id: presetId(p), base: p, preset: p, model: p.model });

/**
 * The setup a chat runs: its own preset, else, for a chat with none approved, its person's default; null with none
 * (EN09). An approved preset that is gone from the settings is null too: the chat never falls back to another by
 * itself (EN12).
 */
export function setupOf(a: Agents, chat: { person: number; preset: string | null }): Setup | null {
  if (!chat.preset) {
    const c = presetFor(a, String(chat.person));
    return c ? whole(c.preset) : null;
  }
  const own = findPreset(a, chat.preset);
  return own ? whole(own) : null;
}

/**
 * The setup a worker or a council seat runs: its preset with the model it picked from those the preset offers (EN26),
 * at the preset's own effort; null once either is gone (EN12).
 */
export function helperSetup(a: Agents, w: { person: number; preset: string | null; model: string | null }): Setup | null {
  const own = setupOf(a, w);
  const model = own ? modelFor(own.base, w.model ?? undefined) : null;
  if (!own || model === null) return null;
  return { ...own, model };
}

/** The active fallback is the setup offered and changed at every request entry point (EN15 EN32). */
export function activeSetup(a: Agents, chat: Parameters<typeof setupOf>[1] & { fallback?: string | null }): Setup | null {
  const own = setupOf(a, chat);
  if (!own || !chat.fallback) return own;
  const p = findPreset(a, chat.fallback);
  return p ? whole(p) : null;
}

/** Whether the preset approved for a chat is gone from the settings (EN12). */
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
export async function machines(sql: SQL): Promise<{ machine: string; name: string; at: Date; logins: string[] }[]> {
  // A retired machine runs no chat any more (IH31).
  return await sql`select t.machine, coalesce(m.name, t.machine) as name, t.at, t.logins from in_touch t left join machines m on m.machine = t.machine
                    where t.retired_gone_at is null order by t.machine` as { machine: string; name: string; at: Date; logins: string[] }[];
}

/** The machine a request names, by its own name or as the Board calls it, which is what the lines show (IH14). */
export const machineNamed = <M extends { machine: string; name: string }>(known: M[], asked: string): M | undefined =>
  known.find((m) => m.machine === asked) ?? known.find((m) => m.name === asked);

/** Why a preset cannot run on a machine for a person, naming what can (EN17 LG02), or null when it can. */
export function cannotRun(a: Agents, p: Preset, machine: string, logins: string[], person?: string): Line | null {
  if (logins.includes(needs(a, p, person))) return null;
  const can = a.presets.filter((x) => logins.includes(needs(a, x, person))).map(presetName);
  return line("presetCannotRun", { preset: presetName(p), machine, login: loginName(p), presets: can.join(", ") || line("presetNoneRuns") });
}

/** The engine a setup names, as a person reads it. */
export const engineName = (e: string): Line => line(ENGINE_NAMES[e as Engine] ?? "engineClaude");

export type Changed = { refused: Line } | { preset: Preset; parts: Line[]; engine: boolean };

/**
 * A change of a chat's setup to another preset (EN15): what changes as a person reads it, and whether the engine does,
 * so its caller runs the steps of a handover first (EN22). A chat whose approved preset is gone takes any preset (BD54).
 */
export function changeOf(now: Setup | null, to: Preset, approvedEngine: string | null = null): Changed {
  const parts: Line[] = [];
  const engine = to.engine !== (now?.preset.engine ?? approvedEngine ?? to.engine);
  if (engine) parts.push(line("partEngine", { engine: engineName(to.engine), model: to.model, effort: to.effort }));
  else {
    if (to.model !== now?.model) parts.push(line("partModel", { model: to.model }));
    if (to.effort !== now?.preset.effort) parts.push(line("partEffort", { effort: to.effort }));
    // Another preset with the same model and effort, such as one with its own compaction, is named by its name.
    if (presetId(to) !== now?.id && !parts.length) parts.push(line("partSetup", { preset: presetName(to) }));
  }
  if (!parts.length) return { refused: line("reasonNoChange") };
  return { preset: to, parts, engine };
}

/**
 * What a person asked to change of a chat's setup: a preset by its ID, or a copy of the chat's preset with another
 * model or effort, made by Approve (EN15 EN34).
 */
export interface Asked { preset?: string; copy?: Preset }

/** A change worked out: the preset the chat goes to, what changes as a person reads it, and whether its engine changes. */
export interface Resolved { to: { preset: string; engine: string }; parts: string; engine: boolean }

/** An effort a copy names that the latest list for the model of the engine version the chat's machine runs lacks, refused as it is asked (EN25 EN34). */
export async function copyEffortUnlisted(sql: SQL, copy: Preset, machine: string): Promise<Line | null> {
  return await effortUnlisted(sql, copy, [copy.model], machine);
}

/**
 * A change asked, worked out against the chat's setup as it is now: when the person asks, to answer them, and again
 * when the change runs, after any change asked before it, so whether the engine changes and where the chat goes are
 * never taken from an older setup (EN15 EN22).
 */
export function resolveChange(a: Agents, chat: { person: number; preset: string | null; engine: string | null; fallback?: string | null }, asked: Asked): Resolved | { refused: Line } {
  // A copy asked for is the preset it would be, whether Approve makes it or finds it made meanwhile (EN34).
  const preset = asked.copy ?? (asked.preset ? findPreset(a, asked.preset) : undefined);
  if (!preset) return { refused: line("presetGone") };
  const c = changeOf(activeSetup(a, chat), preset, chat.engine);
  if ("refused" in c) return c;
  return { to: { preset: presetId(c.preset), engine: c.preset.engine }, parts: c.parts.join(" · "), engine: c.engine };
}


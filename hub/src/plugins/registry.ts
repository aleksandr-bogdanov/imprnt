import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Home } from "../home.ts";
import { readSettings } from "../settings/settings.ts";
import { addLines, dropLines, lineOwner, type LineKey } from "../text/catalog.ts";
import type { HubPlugin } from "./plugin.ts";

// The plugins this machine has (PG01 PG02): those that come with the Hub, in its own plugins folder, and a household's
// private ones, in the plugins folder of the Hub's home. Each is a folder with an index.ts. The rest of the Hub reads
// what they bring from here and names none of them. A plugin that cannot be loaded is left out, with why, and holds up nothing.

export interface Loaded extends HubPlugin { id: string; own: boolean; /** Where its code is. */ folder: string }

const SHIPPED = join(import.meta.dir, "..", "..", "plugins");
export const ownFolder = (home: Home): string => join(home.root, "plugins");
/** Letters and digits alone, since a plugin's kinds, tables and secrets start with its name and what follows is told apart by a hyphen. */
const NAME = /^[a-z][a-z0-9]{1,30}$/;

const loaded = new Map<string, Loaded>();
const broken = new Map<string, string>();

export const plugins = (): Loaded[] => [...loaded.values()];
/** The plugins that could not be loaded, with why. */
export const brokenPlugins = (): { id: string; why: string }[] => [...broken].map(([id, why]) => ({ id, why }));
export const pluginNamed = (id: string): Loaded | undefined => loaded.get(id);

/** Whether a plugin is switched on (PG03): read from the settings at each use, so a switch needs no restart. */
export const pluginOn = (settingsFile: string, id: string): boolean => loaded.has(id) && readSettings(settingsFile).plugins.includes(id);
export function pluginsOn(settingsFile: string): Loaded[] {
  if (!loaded.size) return [];
  const on = readSettings(settingsFile).plugins;
  return plugins().filter((p) => on.includes(p.id));
}

/** Loads every plugin, once for each process, before the store is made or anything serves. `home` null: the Hub's own alone. */
export async function loadPlugins(home: Home | null): Promise<void> {
  serveDoor();
  await loadFrom(SHIPPED, false);
  if (home) await loadFrom(ownFolder(home), true);
}

async function loadFrom(dir: string, own: boolean): Promise<void> {
  if (!existsSync(dir)) return;
  for (const id of readdirSync(dir).sort()) {
    const file = join(dir, id, "index.ts");
    // A folder may be a link to where the plugin's own repository is.
    if (id.startsWith(".") || !statSync(file, { throwIfNoEntry: false })?.isFile() || loaded.get(id)?.own === own) continue;
    try {
      if (!NAME.test(id)) throw new Error("a plugin's folder has a name of small letters and digits alone");
      if (loaded.has(id)) throw new Error("the Hub has a plugin of this name already");
      const made = (await import(file) as { default?: HubPlugin }).default;
      if (!made?.name || typeof made.about !== "string") throw new Error("its index.ts exports no plugin");
      addPlugin(id, made, own, join(dir, id));
    } catch (e) { broken.set(id, String((e as Error)?.message ?? e).split("\n")[0]!); }
  }
}

/** Leaves out a plugin that loaded and then broke. */
export function leaveOut(id: string, why: string): void { dropPlugin(id); broken.set(id, why.split("\n")[0]!); }

/** Takes a plugin in, whole or not at all. */
export function addPlugin(id: string, made: HubPlugin, own: boolean, folder: string): void {
  addLines(id, made.lines ?? {});
  loaded.set(id, { ...made, id, own, folder });
}
/** Takes a plugin out again. */
export function dropPlugin(id: string): void { dropLines(id); loaded.delete(id); broken.delete(id); }

/**
 * The plugin a question's or a post's kind belongs to, or null for the Hub's own: a question's kind starts with the
 * plugin's name and a hyphen, and a post's is one of its lines, or `pluginPost`, whose row says whose it is.
 */
export function pluginOfKind(kind: string): string | null {
  const id = /^([a-z][a-z0-9]*)-/.exec(kind)?.[1];
  return id && loaded.has(id) ? id : lineOwner(kind);
}

// ---- What every plugin brings, for the parts of the Hub that hold such a list ----

export const pluginTables = (of: "tables" | "chatTables" | "never"): string[] => plugins().flatMap((p) => p.store?.[of] ?? []);
/** Of the plugins switched off too, so a save of quiet hours loses none of what a person chose for them. */
export const pluginLineTypes = (): (readonly [LineKey, LineKey])[] => plugins().flatMap((p) => p.lineTypes ?? []);
export const isGeneralLine = (key: LineKey): boolean => plugins().some((p) => p.general?.includes(key));
export const pluginWarning = (key: string): readonly [string, string] | undefined => plugins().map((p) => p.warnings?.[key]).find(Boolean);
export const pluginStep = (key: string): readonly [LineKey, string?] | undefined => plugins().map((p) => p.steps?.[key]).find(Boolean);

let served = false;
/**
 * The one door a plugin imports from, `imprnt-hub/plugin`: wherever its folder is, it gets this very Hub's modules, so a
 * plugin outside the Hub's code needs no copy of it.
 */
function serveDoor(): void {
  if (served) return;
  served = true;
  Bun.plugin({ name: "imprnt-hub/plugin", setup(build) {
    build.module("imprnt-hub/plugin", async () => ({ exports: await import("../plugin.ts"), loader: "object" }));
  } });
}

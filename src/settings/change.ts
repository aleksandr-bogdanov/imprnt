import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CoreError } from "../errors.ts";
import { commitAround, type Around } from "../save/around.ts";
import { setPerson } from "../setup/setup.ts";
import { line, type Line } from "../text/catalog.ts";
import { openVault } from "../vault/locate.ts";
import { locked } from "../vault/lock.ts";
import { writeVault } from "../vault/write.ts";
import { belowLeast, checkedSettings, vaultBelowLeast, DEFAULTS, readSettings, SETTINGS_FILE, type Settings } from "./settings.ts";

// Core's settings, which a person changes with the CLI when there is no hub (SU20). Each change is checked like the
// file is read, so a value out of range is refused and the file stays as it was, and each change is one commit.

/** Every setting a person can change, the vault's person first. */
export const SETTING_NAMES = ["person", ...Object.keys(DEFAULTS)] as (keyof Settings)[];

/** A setting's value as a person reads and types it: a list joined by commas. */
export const shown = (v: Settings[keyof Settings]) => (Array.isArray(v) ? v.join(", ") : String(v ?? ""));

/** Each setting and its value now, in the order of `SETTING_NAMES`; one the file holds below the least Core takes says so (RL03). */
export function listSettings(folder: string): Line[] {
  const vault = openVault(folder);
  const s = readSettings(vault);
  const low = vaultBelowLeast(vault);
  return SETTING_NAMES.map((name) => {
    const b = low.find((l) => l.name === name);
    return b ? line("settingRaised", { name, value: shown(s[name]), was: b.was }) : line("setting", { name, value: shown(s[name]) });
  });
}

/** The typed text as the value the setting takes: a number, true or false, or a list given with commas. */
function parsed(name: keyof Settings, text: string): unknown {
  const like = DEFAULTS[name];
  if (typeof like === "number") return text.trim() === "" ? NaN : Number(text);
  if (typeof like === "boolean") return text === "true" || text === "on" ? true : text === "false" || text === "off" ? false : text;
  if (Array.isArray(like)) return text.split(",").map((t) => t.trim()).filter(Boolean);
  return text;
}

/**
 * Changes one setting and commits it, after the commit of what was written around core, which the answer carries
 * with what it breaks (X39). The vault's person goes through the rename of SU15, so its note follows. An unknown name
 * is refused with the list of the ones there are.
 */
export function changeSetting(folder: string, name: string, text: string, now: Date = new Date()): { line: Line; around: Around } {
  const vault = openVault(folder);
  if (!(SETTING_NAMES as string[]).includes(name)) throw new CoreError("UNKNOWN_SETTING", line("unknownSetting", { name, names: SETTING_NAMES.join(", ") }));
  const key = name as keyof Settings;
  return locked(vault, () => {
    const around = commitAround(vault, now);
    if (key === "person") {
      const to = text.trim();
      return { line: line(setPerson(vault, to) === null ? "settingSame" : "settingChanged", { name, value: to }), around };
    }
    const raw = JSON.parse(readFileSync(join(vault, SETTINGS_FILE), "utf8")) as Record<string, unknown>;
    // What the file holds, not what it is read as: a value below a raised least is read as the least, and is mended by setting the least (RL03).
    const before = key in raw ? raw[key] as Settings[typeof key] : readSettings(vault)[key];
    const value = parsed(key, text);
    const low = belowLeast({ [key]: value })[0];
    if (low) throw new CoreError("BAD_SETTINGS", `${SETTINGS_FILE}: ${key} must be a whole number, ${low.least} or more.`);
    const next = checkedSettings({ ...raw, [key]: value })[key];
    if (JSON.stringify(next) === JSON.stringify(before)) return { line: line("settingSame", { name, value: shown(before) }), around };
    writeVault(vault, [{ path: SETTINGS_FILE, bytes: JSON.stringify({ ...raw, [key]: next }, null, 2) + "\n" }], `Settings: ${name} is now ${shown(next)}`);
    return { line: line("settingChanged", { name, value: shown(next) }), around };
  });
}

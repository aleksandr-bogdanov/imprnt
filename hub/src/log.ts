import { HubError } from "./errors.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "./clock.ts";
import { linkFree, writeInHome, type Home } from "./home.ts";
import { LEVELS, readSettings, type Level } from "./settings/settings.ts";
import { line, type LineKey } from "./text/catalog.ts";

// The Hub's one logger (X29): four standard levels, and the Log detail setting, read at each line, decides which reach
// the log. Every line comes from the catalog (X18), so no password or key is ever written into one (X27).

export const atLeast = (level: string, floor: Level) => LEVELS.indexOf(level as Level) >= LEVELS.indexOf(floor);

export interface Log {
  write(level: Level, key: LineKey, slots?: Record<string, string | number>): void;
}

export function fileLog(home: Home, clock: Clock): Log {
  const file = join(home.logs, "hub.log");
  return {
    write(level, key, slots = {}) {
      if (!atLeast(level, readSettings(home.settings).settings.logLevel)) return;
      if (linkFree(home.root, file, "file") === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: file }));
      if (linkFree(home.root, home.logs) === "absent") mkdirSync(home.logs, { recursive: true, mode: 0o700 });
      if (linkFree(home.root, file, "file") === "absent") writeInHome(home, file, "", { fresh: true });
      writeInHome(home, file, `${clock.now().toISOString()} ${level} ${line(key, slots)}\n`, { append: true });
    },
  };
}

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkFree, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import type { Engine } from "./presets.ts";

export const PROGRAM: Record<Engine, string> = { "claude-code": "claude", codex: "codex", opencode: "opencode" };
export const programFolder = (home: Home) => join(home.root, "programs");
export const programRecord = (home: Home, engine: Engine) => join(programFolder(home), `${engine}.json`);

/** The private installation takes precedence over an old machine copy, including in an already running service. */
export function engineProgram(home: Home | undefined, programs: Machine, engine: Engine): string | null {
  if (home) {
    const record = programRecord(home, engine);
    if (linkFree(home.root, record, "file") === "ok") {
      try {
        const path: unknown = JSON.parse(readFileSync(record, "utf8"));
        if (typeof path === "string" && linkFree(programFolder(home), path, "file") === "ok" && Bun.which(path)) return path;
      } catch { /* An incomplete install does not hide a machine's existing program. */ }
    }
  }
  return Bun.which(PROGRAM[engine], { PATH: programs.path });
}

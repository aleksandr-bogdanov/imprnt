import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Machine } from "./prerequisites.ts";
import type { Finding } from "./store/store.ts";
import { runTool } from "./backup/programs.ts";
import { compareVersions } from "./engines/programs.ts";

// Git's --attr-source arrived in 2.43. The backup commands use restic 0.19.1's check --tag and restore --overwrite.
// Keep the supported command contracts here so installation and the recurring check judge the same versions.
export const REQUIRED = { git: "2.43.0", restic: "0.19.1" } as const;
export type VersionedProgram = keyof typeof REQUIRED;

export async function versionProblem(m: Machine, program: VersionedProgram, signal?: AbortSignal): Promise<Finding | null> {
  const executable = Bun.which(program, { PATH: m.path });
  const slots = { program, minimum: REQUIRED[program] };
  const problem = (key: "programMissingWhat" | "programUnreadWhat" | "programOldWhat", version = ""): Finding => ({
    kind: "program-version", subject: program, what: { key, slots: { ...slots, version } },
    todo: { key: "programVersionTodo", slots }, facts: [],
  });
  if (!executable) return problem("programMissingWhat");
  const dir = mkdtempSync(join(tmpdir(), "imprnt-hub-version-"));
  try {
    const r = await runTool([executable, program === "restic" ? "version" : "--version"], {
      cwd: dir, env: { PATH: m.path, HOME: dir, TMPDIR: dir, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
    });
    const version = r.out.match(/\b\d+\.\d+\.\d+\b/)?.[0];
    if (r.code !== 0 || !version) return problem("programUnreadWhat");
    return compareVersions(version, REQUIRED[program]) < 0 ? problem("programOldWhat", version) : null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

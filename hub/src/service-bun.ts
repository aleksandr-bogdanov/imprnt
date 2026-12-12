import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { ServiceError } from "./services.ts";

/** Resolve before rendering services or starting children. Keep the executable link, never its versioned Cellar target (IH34). */
export function serviceBun(path: string, executable = process.execPath): string {
  const brew = executable.match(/^(.*)\/Cellar\/(bun(?:@[^/]+)?)\/[^/]+\/bin\/bun$/);
  const candidates = [
    Bun.which("bun", { PATH: path }),
    ...(brew ? [join(brew[1]!, "bin/bun"), join(brew[1]!, "opt", brew[2]!, "bin/bun")] : []),
    executable,
  ];
  for (const value of candidates) {
    if (!value || !isAbsolute(value)) continue;
    const candidate = normalize(value);
    if (candidate.includes("/Cellar/")) continue;
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch { /* A missing or dangling link cannot be registered for boot. */ }
  }
  throw new ServiceError({ key: "repairCauseBunMissing" });
}

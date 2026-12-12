// Test-only: every vault file's bytes, excluding git's working-copy bookkeeping.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export function vaultBytes(vault: string, rel = ""): Record<string, string> {
  return Object.fromEntries(readdirSync(join(vault, rel), { withFileTypes: true }).filter((e) => e.name !== ".git").sort((a, b) => a.name.localeCompare(b.name)).flatMap((e): [string, string][] => {
    const p = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory() ? Object.entries(vaultBytes(vault, p)) : e.isFile() ? [[p, readFileSync(join(vault, p)).toString("hex")]] : [];
  }));
}

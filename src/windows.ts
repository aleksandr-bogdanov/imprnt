import { spawnSync } from "node:child_process";
import { join } from "node:path";

/** Windows system services are found under SystemRoot even on a PATH with no PowerShell folder. */
export function powerShell(script: string, vars: Record<string, string> = {}) {
  const root = process.env.SystemRoot;
  if (!root) throw new Error("SystemRoot is missing; restore the Windows system environment and try again.");
  return spawnSync(join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $ErrorActionPreference = "Stop"; ' +
      // Progress, such as a cold module cache's, would reach stderr as CLIXML; an error is its message alone, one line.
      "$ProgressPreference = 'SilentlyContinue'; trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }; " + script, "utf16le").toString("base64")],
    { encoding: "utf8", env: { ...process.env, ...vars }, windowsHide: true });
}

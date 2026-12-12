import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
import { powerShell } from "../windows.ts";

/** The machine account's full name (SU15): `id -F` on macOS, the Windows account service, or the passwd name field. */
export function accountFullName(): { name: string; login: string } {
  const login = userInfo().username;
  const run = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return r.status === 0 ? (r.stdout ?? "").trim() : "";
  };
  if (process.platform === "win32") {
    // SID lookup works for local and Microsoft-connected accounts without quoting a login in a command.
    // Domain accounts without a local entry keep the existing login fallback.
    try {
      const r = powerShell("$id = [System.Security.Principal.WindowsIdentity]::GetCurrent(); (Get-LocalUser -SID $id.User).FullName");
      return { name: r.status === 0 ? r.stdout.trim() : "", login };
    } catch { return { name: "", login }; }
  }
  const name = process.platform === "darwin" ? run("id", ["-F", login]) : nameFromPasswd(run("getent", ["passwd", login]));
  return { name, login };
}

/** The full name in a passwd line: the first comma-separated part of its fifth field, the rest being office and phone. */
function nameFromPasswd(line: string): string {
  return line.split(":")[4]?.split(",")[0]?.trim() ?? "";
}

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { homeAt, linkFree, writeInHome, type Home } from "../home.ts";
import { runInstall, realRunner, type Runner } from "../runner.ts";
import { ServiceError } from "../services.ts";
import { dockerState, type DockerAt } from "./docker.ts";

// Docker Desktop needs a graphical login; a user LaunchAgent starts it there, including when its
// own start-at-login preference is off. Linux uses Docker's existing system service (IH34 GF23).
export const LABEL = "imprnt.hub.docker-desktop";
export const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const fileOf = (at: DockerAt) => join(at.programs.home, "Library", "LaunchAgents", `${LABEL}.plist`);
/** The login agent the Hub writes for this home: the exact text uninstall and removeDockerStartup accept as its own. */
export const definition = (home: Home) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>WorkingDirectory</key><string>${xml(home.root)}</string>
<key>ProgramArguments</key><array><string>/usr/bin/open</string><string>-a</string><string>Docker</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
`;

/**
 * Docker's start at boot or sign-in: null when it is in place, "agent" when a login item of the Hub's name holds other
 * content or sits behind a link, which is left as it is; otherwise the installer's own failure.
 */
export async function dockerStartup(at: DockerAt & { home: Home; platform: NodeJS.Platform }, runner: Runner = realRunner): Promise<null | "admin" | "missing" | "failed" | "agent"> {
  if (at.signal?.aborted) return "failed";
  if (at.platform === "linux") {
    // A daemon that answers, this account allowed or not, may be rootless or managed elsewhere: never enable a
    // competing system daemon, and never ask for privilege the account's own Docker access would not fix.
    const state = await dockerState(at);
    if (state === "running" || state === "denied") return null;
    if (at.signal?.aborted) return "failed";
    return runInstall(runner, ["sudo", "--non-interactive", "systemctl", "enable", "--now", "docker.service"], at.programs);
  }
  if (at.platform !== "darwin") return "failed";
  const file = fileOf(at);
  const state = linkFree(at.programs.home, file, "file");
  if (state === "refused" || (state === "ok" && readFileSync(file, "utf8") !== definition(at.home))) return "agent";
  if (state === "absent") {
    mkdirSync(dirname(file), { recursive: true });
    writeInHome(homeAt(at.programs.home), file, definition(at.home), { fresh: true, mode: 0o644 });
  }
  if (await dockerState(at) === "stopped") return runInstall(runner, ["open", "-a", "Docker"], at.programs);
  return null;
}

/** Remove only our login registration. Docker itself may serve other applications and stays installed. */
export function removeDockerStartup(at: DockerAt & { home: Home; platform: NodeJS.Platform }): void {
  if (at.platform !== "darwin") return;
  const file = fileOf(at);
  const state = linkFree(at.programs.home, file, "file");
  if (state === "absent") return;
  if (state !== "ok" || readFileSync(file, "utf8") !== definition(at.home)) throw new ServiceError({ key: "repairCauseRemove" });
  rmSync(file);
}

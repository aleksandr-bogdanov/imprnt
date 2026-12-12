import { existsSync } from "node:fs";
import { join } from "node:path";
import { linkFree, machineLogin } from "../home.ts";
import { setSecret, writeValue } from "../secrets/store.ts";
import { connect } from "../store/postgres.ts";
import type { InstallDeps } from "../install.ts";
import { installCommandsRefusal, needsTerminal, runInstallCommand, shown, terminalOf } from "../install-command.ts";
import { readSettings, saveSettings, underSettingsLock, type Recognizers } from "../settings/settings.ts";
import { line } from "../text/catalog.ts";
import { ffmpegOf } from "./audio.ts";
import { PARAKEET_MODEL, voiceDir } from "./recognizer.ts";

// The install's voice part (VN04): one recognizer for the household, Parakeet on this machine or Deepgram with its key.
// Like the programs the Hub needs, it shows the commands that set it up here and runs them, each an argument array,
// through the runner seam, only after a yes; one that may ask for the administrator password runs on the person's
// terminal, and without one the part refuses first (IH24). ffmpeg, which cuts voice notes into pieces, comes with it.

/** Writes a value the install was given and lists it as set by it (SE12); with no database yet, the Board lists it as needed. */
async function setInstalled(deps: InstallDeps, name: string, value: string): Promise<void> {
  const write = () => writeValue(deps.home, name, value);
  let sql;
  try {
    try { sql = connect(deps.home, machineLogin(deps.machine), undefined, 1); await sql`select 1`; } catch { sql = undefined; }
    // With the database there, the value is written and listed under its lock, as a Set on the Board is (SE02 SE14);
    // before it is made, only written, and the install lists it once it is.
    if (sql) await setSecret(sql, deps.home, deps.machine, name, write, "install", deps.clock.now());
    else write();
  } finally { await sql?.close().catch(() => {}); }
}

/** sherpa-onnx's release that runs Parakeet, built for each machine (github.com/k2-fsa/sherpa-onnx releases, v2.0.1). */
const SHERPA = "v2.0.1";
const RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download";

/** The build of sherpa-onnx for this machine: static, so it needs no library beside it. */
function sherpaBuild(platform: NodeJS.Platform, arch: string): string {
  const os = platform === "darwin" ? "osx" : "linux";
  const cpu = arch === "arm64" ? (platform === "darwin" ? "arm64" : "aarch64") : "x64";
  return `sherpa-onnx-${SHERPA}-${os}-${cpu}-static`;
}

/** The commands that install ffmpeg: Homebrew on macOS, apt on Debian. */
const FFMPEG: Partial<Record<NodeJS.Platform, string[][]>> = {
  darwin: [["brew", "install", "ffmpeg"]],
  linux: [["sudo", "apt-get", "install", "--yes", "ffmpeg"]],
};

/** The commands that put sherpa-onnx's program and Parakeet's model into the Hub's home (sherpa-onnx docs: NeMo transducer models). */
export function parakeetCommands(dir: string, platform: NodeJS.Platform, arch: string): string[][] {
  const build = sherpaBuild(platform, arch);
  const runtime = join(dir, `${build}.tar.bz2`);
  const model = join(dir, `${PARAKEET_MODEL}.tar.bz2`);
  return [
    ["mkdir", "-p", dir],
    ["curl", "-fL", "-o", runtime, `${RELEASES}/${SHERPA}/${build}.tar.bz2`],
    ["tar", "-xjf", runtime, "-C", dir],
    ["curl", "-fL", "-o", model, `${RELEASES}/asr-models/${PARAKEET_MODEL}.tar.bz2`],
    ["tar", "-xjf", model, "-C", dir],
    ["rm", runtime, model],
  ];
}

/**
 * The voice part; true when it set a recognizer up, null when it was chosen but not set up, a command failed or was
 * refused, its folder behind a link or its setting refused, and it said why; false otherwise. Asked only while none is set, so a second install changes nothing.
 */
export async function voiceStage(deps: InstallDeps, arch: string = process.arch): Promise<boolean | null> {
  const { say, home } = deps;
  const now = readSettings(home.settings);
  if (now.settings.recognizer !== "none") { say(line("installVoiceSame", { recognizer: now.settings.recognizer })); return false; }
  const answer = (await deps.ask(line("installVoiceAsk")))?.trim().toLowerCase() ?? "";
  if (answer !== "parakeet" && answer !== "deepgram") { say(line("installVoiceNone")); return false; }
  const chosen: Recognizers = answer;
  let key = "";
  if (chosen === "deepgram") {
    key = (await deps.ask(line("installVoiceKeyAsk"), { secret: true }))?.trim() ?? "";
    if (!key) { say(line("installVoiceNoKey")); return false; }
  }
  // What the voice part writes in the Hub's home is never reached through a link: the program and model folder, and the
  // key's folder and file. A path behind one stops the part, which was not set up.
  const writes: [string, "folder" | "file"][] = chosen === "parakeet" ? [[voiceDir(home), "folder"]] : [[home.secrets, "folder"], [home.keys, "folder"], [join(home.keys, "deepgram"), "file"]];
  const linked = writes.find(([path, leaf]) => linkFree(home.root, path, leaf) === "refused");
  if (linked) { say(line("installVoiceBehindLink", { path: linked[0] })); return null; }
  const commands = [
    ...(ffmpegOf(deps.programs) ? [] : FFMPEG[deps.platform] ?? []),
    ...(chosen === "parakeet" ? parakeetCommands(voiceDir(home), deps.platform, arch) : []),
  ];
  if (commands.length) {
    say(line("installVoiceCommands", { recognizer: chosen }), ...commands.map((c) => line("installCommand", { command: shown(c) })));
    // Only the commands that need the password are left to the person: a rerun finds ffmpeg and runs the rest itself.
    const refusal = installCommandsRefusal(commands.filter(needsTerminal), terminalOf(deps));
    if (refusal) { say(refusal); return null; }
    const yes = (await deps.ask(line("installVoiceRunAsk")))?.trim().toLowerCase();
    if (yes !== "y" && yes !== "yes") { say(line("installVoiceNotRun", { recognizer: chosen })); return false; }
    for (const c of commands) {
      const failure = await runInstallCommand(deps.runner, c, deps.programs, deps, line("installVoicePart"));
      if (failure) { say(failure); return null; }
    }
  }
  if (key) {
    // Held as every key the Hub pays with is: in the secret store, listed as set by the install (EN18 SE02 SE06).
    await setInstalled(deps, "keys/deepgram", key);
  }
  // Before the database exists there can be no Board writer. Once installed, a failed connection never bypasses its lock.
  const save = () => saveSettings(home.settings, { recognizer: chosen }, now.version);
  const sql = existsSync(join(home.data, "PG_VERSION")) ? connect(home, machineLogin(deps.machine), undefined, 1) : null;
  let saved;
  try { saved = sql ? await underSettingsLock(sql, save) : save(); }
  finally { await sql?.close(); }
  if (!saved.ok) { say(line("installSettingRefused", { setting: line("settingRecognizer"), reason: saved.line })); return null; }
  say(line("installVoiceSet", { recognizer: chosen }));
  return true;
}

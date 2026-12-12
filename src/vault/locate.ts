import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { CoreError } from "../errors.ts";
import { SETTINGS_FILE } from "../settings/settings.ts";

export interface VaultChoice {
  /** The `--vault` flag, for one start: the only way to name a vault besides the machine file (SU16). */
  vault?: string;
  /** `--unsafe-multiple-vaults`: the only override of one vault per machine (SU11). */
  unsafeMultipleVaults?: boolean;
}

/**
 * The person's home folder: HOME where it is set, else the system's own, which on Windows is USERPROFILE. HOME is read
 * first because Node's homedir() reads it, but not every runtime does at each call.
 */
export function home(): string {
  const h = process.env.HOME || homedir();
  if (!h || !isAbsolute(h)) throw new CoreError("NO_HOME", "the home folder is not a full path, so Core cannot find the machine's vault. Set HOME and try again.");
  return h;
}

/** The machine file that names the machine's one vault on one line (SU10). */
export const machineFile = () => join(home(), ".config", "imprnt", "vault");

export const defaultVault = () => join(home(), "imprnt");

/** A folder's real place, following links, also when its last parts do not exist yet (SU04). */
export function realPlace(folder: string): string {
  const abs = resolve(folder);
  let at = abs;
  const rest: string[] = [];
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) throw new CoreError("NO_VAULT", `cannot resolve ${folder}: its filesystem root is unavailable. Connect that drive or choose a folder on an available drive.`);
    rest.unshift(basename(at));
    at = up;
  }
  return join(realpathSync(at), ...rest);
}

/** A folder is a vault when it holds the vault's settings file (SU10). Every command and setup ask only this. */
export function isVault(folder: string): boolean {
  const p = join(folder, SETTINGS_FILE);
  return existsSync(p) && statSync(p).isFile();
}

/** The vault the machine file names, if it names one. */
export function recordedVault(): string | undefined {
  const file = machineFile();
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, "utf8").split("\n")[0]!.trim();
  return line || undefined;
}

/** The machine's one vault: the one its machine file names, else `~/imprnt` when that holds a vault (SU10 SU03). */
export function machineVault(): string | undefined {
  return recordedVault() ?? (isVault(defaultVault()) ? defaultVault() : undefined);
}

export function recordMachineVault(folder: string): void {
  const file = machineFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, realPlace(folder) + "\n");
  renameSync(tmp, file);
}

/** The vault a folder sits inside, judged by where the folder really is, or null (SU04). */
export function enclosingVault(folder: string): string | null {
  let at = dirname(realPlace(folder));
  for (;;) {
    if (isVault(at)) return at;
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}

/**
 * The vault every command uses: `--vault`, else the one the machine file names, else `~/imprnt`. A named folder that
 * holds no vault is refused, never swapped for another vault (X09).
 */
export function locateVault(choice: VaultChoice = {}): string {
  return openVault(choice.vault ?? recordedVault() ?? defaultVault());
}

/** A vault's real path, refusing a folder that is no vault. */
export function openVault(folder: string): string {
  const real = realPlace(folder);
  if (!isVault(real)) throw new CoreError("NO_VAULT", `no vault at ${real}.`);
  return real;
}

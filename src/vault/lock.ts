import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CoreError } from "../errors.ts";
import { gitDirOf } from "../git/git.ts";
import { DEFAULTS, settingsOrDefaults } from "../settings/settings.ts";
import { isVault } from "./locate.ts";
import { line } from "../text/catalog.ts";
import { show } from "../text/out.ts";
import { settlePair } from "./pair.ts";

/** The vaults this process holds now, so a call made inside another call of the same process does not wait for itself. */
const held = new Set<string>();

/** How often a waiting call looks at the lock again. */
const TICK_MS = 100;

/**
 * Runs one call of core with the vault to itself for its whole length: planning, the commit of what changed outside
 * core, the writes and the final commit (X31 IG30). The lock is one exclusive create of a file in `.git/`, so git never
 * keeps it. Another session waits, says why, and refuses with the reason when the wait runs out (X04). A lock whose
 * process is gone is taken over. A vault being made has no settings yet, and one whose settings do not parse is mended
 * by Undo, so both wait the default. A pair of writes a killed call left half done is finished or taken back first (SZ17).
 */
export function locked<T>(vault: string, call: () => T): T {
  if (held.has(vault)) return call();
  const lock = join(gitDirOf(vault), "imprnt.lock");
  const seconds = (isVault(vault) ? settingsOrDefaults(vault) : DEFAULTS).lockWaitSeconds;
  for (let tick = 0; ; tick++) {
    const holder = take(lock, vault);
    if (holder === null) break;
    if (tick * TICK_MS >= seconds * 1000) {
      throw new CoreError("VAULT_BUSY", `the vault is busy: another session (process ${holder}) held ${lock} for all of ${seconds} seconds. Nothing was written. Try again when it ends, or remove that file if no imprnt process is running.`);
    }
    if (tick === 0) show("err", line("waiting", { holder, seconds }));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, TICK_MS);
  }
  held.add(vault);
  try {
    settlePair(vault);
    return call();
  } finally {
    held.delete(vault);
    rmSync(lock, { force: true });
  }
}

/** Takes the lock and returns null, or returns the process that holds it. A pid that cannot be read counts as held. */
function take(lock: string, vault: string): string | null {
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    return null;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new CoreError("NO_VAULT", `the vault at ${vault} has no git repository, so nothing can be written. Run setup with --vault naming it to make one.`);
    if (code !== "EEXIST") throw e;
  }
  let pid: string;
  try { pid = readFileSync(lock, "utf8").trim(); } catch { return take(lock, vault); }
  if (/^\d+$/.test(pid) && !alive(Number(pid))) {
    rmSync(lock, { force: true });
    return take(lock, vault);
  }
  return pid || "unknown";
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

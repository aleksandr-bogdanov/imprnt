import { homedir } from "node:os";
import { delimiter, isAbsolute } from "node:path";

/**
 * Bun reads `bunfig.toml`, whose preloads run before any script, and `.env` files from the folder it starts in. The
 * Hub starts Bun programs in folders an engine or a person can write: an engine starts the Hub's tool servers and Core
 * in its own working folder. So every Bun program the Hub starts, or hands an engine to start, reads neither (EN29).
 */
export const BUN_SEALED = ["--config=/dev/null", "--no-env-file"] as const;

/** The one way the Hub runs a Bun script: `bun` with configuration and environment files off, then the script and its arguments. */
export const bunScript = (bun: string, script: string, ...args: string[]): string[] => [bun, ...BUN_SEALED, script, ...args];

/**
 * A PATH with only its absolute entries. A relative entry is looked up from whatever folder a program starts in, such as
 * an engine's working folder, where an agent could put a program of the same name.
 */
export const absolutePath = (path: string): string => path.split(delimiter).filter((d) => isAbsolute(d)).join(delimiter);

/** The machine's programs as the Hub's own process finds them: its PATH's absolute entries and its account's home. */
export const hostPrograms = (env: Record<string, string | undefined>): { path: string; home: string } =>
  ({ path: absolutePath(env.PATH ?? ""), home: env.HOME || homedir() });

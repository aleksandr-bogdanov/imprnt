import type { SQL } from "bun";
import { accessSync, constants, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { linkFree, namedVaults, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { line, type Line } from "../text/catalog.ts";
import { keyPairs, recorded, referenceOf, REMOTE } from "./copies.ts";
import { openRepo } from "./git.ts";

// A vault a person already has, used where it is (IH26 IH22): the one Core keeps on the machine, offered as the default
// answer, or a folder the person names. It is looked into from itself, before it is theirs, with the same checks the
// sync makes of a copy, so a vault the sync would refuse is refused now, with the reason, and never half used.

/**
 * The vault Core keeps on this machine for the account running the install: the one its machine file names, else
 * `~/imprnt` when that holds a vault (SU10); null when there is none. Read as plain text: the Hub never imports Core (X20).
 */
export function coreVault(programs: Machine): string | null {
  let named = "";
  try { named = readFileSync(join(programs.home, ".config", "imprnt", "vault"), "utf8").split("\n")[0]!.trim(); } catch { /* no machine file */ }
  try {
    const real = realpathSync(named || join(programs.home, "imprnt"));
    return linkFree(real, join(real, ".imprnt", "settings.json"), "file") === "ok" ? real : null;
  } catch { return null; }
}

/** The person a vault's settings name, as Core's setup wrote it; null when it names none or does not read. */
export function vaultPerson(vault: string): string | null {
  try {
    const p = (JSON.parse(readFileSync(join(vault, ".imprnt", "settings.json"), "utf8")) as { person?: unknown }).person;
    return typeof p === "string" && p.trim() ? p.trim() : null;
  } catch { return null; }
}

/** Whether `path` is `folder` or lies inside it. */
function within(folder: string, path: string): boolean {
  const r = relative(folder, path);
  return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

/**
 * The parts of a Core vault the Hub reads and writes, each the kind it must be (IH26). Core's setup makes no `raw/`, so
 * a vault has one only once a record was kept there: it is checked where it is.
 */
const PARTS: [string, "folder" | "file"][] = [[".imprnt", "folder"], [join(".imprnt", "settings.json"), "file"], ["wiki", "folder"], [".git", "folder"]];

/**
 * Whether `folder` can be `person`'s vault on this machine, where it is (IH26 IH22): its real path when it can, else
 * why not. On an added machine it must also be a copy of that person's vault in the household, on its line of changes
 * and holding its first commit as the main machine recorded it (SY07), and it is given the household's copy as its
 * remote, as a copy the join makes has. Nothing is recorded here: the caller names it once the rest of its step holds.
 */
export async function namedVault(d: { home: Home; programs: Machine; sql: SQL; signal?: AbortSignal }, person: { id: number; name: string }, folder: string): Promise<{ path: string } | { reason: Line }> {
  const asked = folder.trim().replace(/^~(?=\/|$)/, d.programs.home);
  if (!isAbsolute(asked)) return { reason: line("vaultNotFull") };
  let path: string;
  try { path = realpathSync(asked); } catch { return { reason: line("vaultNotThere") }; }
  const parts: [string, "folder" | "file"][] = [...PARTS, ...(lstatSync(join(path, "raw"), { throwIfNoEntry: false }) ? [["raw", "folder"] as [string, "folder"]] : [])];
  if (parts.some(([part, leaf]) => linkFree(path, join(path, part), leaf) !== "ok")) return { reason: line("vaultNotCore") };
  const home = realpathSync(d.home.root);
  if (within(home, path) || within(path, home)) return { reason: line("vaultInHome") };
  if ([...namedVaults(d.home)].some(([id, v]) => id !== person.id && (within(v, path) || within(path, v)))) return { reason: line("vaultOthers") };
  try {
    for (const [part, leaf] of [["", "folder"] as const, ...parts]) accessSync(join(path, part), constants.R_OK | constants.W_OK | (leaf === "folder" ? constants.X_OK : 0));
  } catch { return { reason: line("vaultNoAccess") }; }
  const remote = referenceOf(d.home, "vault", person.id);
  const opened = await openRepo({ home: d.home, programs: d.programs, dir: path, remote, base: path, pairs: keyPairs(d.home), ...(d.signal ? { signal: d.signal } : {}) });
  if ("refused" in opened) return { reason: opened.setting ? line("vaultSetting", { setting: opened.setting }) : line(opened.refused === "syncReasonOther" ? "vaultGitOther" : "vaultGitFailed") };
  // The main machine's own vault is the household's reference, whose first commit the sync records at its first run.
  if (remote === null) return { path };
  const g = opened.git;
  // Asking the main machine's endpoint for its lines also has it record its reference's identity (serve.ts).
  const advertised = await g(["ls-remote", "--symref", remote, "HEAD"]);
  const branch = advertised.code === 0 ? advertised.out.match(/^ref: refs\/heads\/(\S+)\tHEAD$/m)?.[1] : undefined;
  const known = branch ? await recorded(d.sql, `vault:${person.id}`) : null;
  if (!branch || !known) return { reason: line("vaultNoReference", { person: person.name }) };
  const head = await g(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (head.code !== 0 || head.out.trim() !== branch) return { reason: line("vaultOtherLine", { person: person.name }) };
  const roots = await g(["rev-list", "--max-parents=0", "HEAD"]);
  if (roots.code !== 0) return { reason: line("vaultGitFailed") };
  if (!roots.out.split("\n").includes(known.root)) return { reason: line("vaultOtherNotes", { person: person.name }) };
  // The household's copy as its remote, unless it names it already: the settings check refused any other address.
  const url = await g(["config", "--get", `remote.${REMOTE}.url`]);
  if (url.code !== 0 && (await g(["remote", "add", REMOTE, remote])).code !== 0) return { reason: line("vaultGitFailed") };
  return { path };
}

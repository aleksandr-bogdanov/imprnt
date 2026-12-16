import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitDirOf } from "../git/git.ts";
import { filesNamedIn } from "../notes/references.ts";

// Vault Check reads every raw record for the files it names (VC39), and the Save tool runs Vault Check on every write
// (X39). A vault with gigabytes of records would spend minutes on each save decoding the same unchanged text again, so
// the names each record holds are kept, by what the record is (its size and time, then its bytes' hash), in memory for a
// long-running server and in the git folder for the next start. The answer is the same as reading the text again.

/** A file with a NUL byte in its first 8,000 bytes is binary, as git judges it: it is no text and names nothing. */
export const isBinary = (bytes: Uint8Array) => bytes.subarray(0, 8000).includes(0);

interface Store { roots: string; byStat: Record<string, string>; byHash: Record<string, string[]> }

const stores = new Map<string, Store>();
const FILE = "imprnt-record-names.json";

/** What this process read in a harvest's or a run's own working copy, by its place, size and time: the copy goes when its work ends. */
const copies = new Map<string, string>();

/** The shared git folder, so a harvest's or a run's own working copy reuses what the vault's checkout learned. */
function commonGitDir(vault: string): string {
  const dir = gitDirOf(vault);
  const at = dir.indexOf("/.git/worktrees/");
  return at < 0 ? dir : dir.slice(0, at + "/.git".length);
}

/**
 * The kept names, which hold for the vault's checkout and every working copy of it: a copy's own folder is in no record
 * but one written there, so it is no part of what the names depend on, and no copy makes another read its records again.
 */
function storeOf(vault: string, roots: readonly string[]): { store: Store; file: string; copy: boolean } {
  const file = join(commonGitDir(vault), FILE);
  const copy = commonGitDir(vault) !== gitDirOf(vault);
  const key = [...new Set(roots.filter((r) => !copy || !ownFolder(vault).includes(r)).map((r) => realpathSync(r)))].join("\n");
  let store = stores.get(file);
  if (!store) {
    try { store = JSON.parse(readFileSync(file, "utf8")) as Store; } catch { store = undefined; }
    if (!store || typeof store.byStat !== "object" || typeof store.byHash !== "object") store = { roots: key, byStat: {}, byHash: {} };
    stores.set(file, store);
  }
  // The names an absolute path counts as the vault's depend on where the vault is (filesNamedIn's roots).
  if (store.roots !== key) { store.roots = key; store.byStat = {}; store.byHash = {}; }
  return { store, file, copy };
}

/** A folder as given and as it really is, which a text may name either way. */
const ownFolder = (dir: string): string[] => [dir, realpathSync(dir)];

/**
 * The files each raw record names, for one reading of the vault. `bytes` is a planned write's content, which is read
 * as given and never kept. `save` writes what was learned for the next start; failing to write it changes no answer.
 */
export function recordNames(vault: string, roots: readonly string[]) {
  const { store, file, copy } = storeOf(vault, roots);
  const own = copy ? ownFolder(vault) : [];
  let changed = false;
  const fromBytes = (bytes: Buffer): string[] => (isBinary(bytes) ? [] : filesNamedIn(bytes.toString("utf8"), roots));
  return {
    namesOf(path: string, planned?: Buffer): string[] | null {
      if (planned) return fromBytes(planned);
      const at = join(vault, path);
      let stat;
      try { stat = statSync(at); } catch { return null; }
      const statKey = `${path}\0${stat.size}\0${stat.mtimeMs}`;
      const copyKey = `${vault}\0${statKey}`;
      const known = store.byStat[statKey] ?? copies.get(copyKey);
      if (known !== undefined && store.byHash[known]) return store.byHash[known]!;
      let bytes: Buffer;
      try { bytes = readFileSync(at); } catch { return null; }
      const hash = createHash("sha1").update(bytes).digest("hex");
      let names = store.byHash[hash];
      if (!names) {
        names = fromBytes(bytes);
        // A record that names the copy's own folder says something else once it is in the vault.
        if (own.some((folder) => bytes.includes(folder))) return names;
        store.byHash[hash] = names;
        changed = true;
      }
      if (copy) copies.set(copyKey, hash);
      else { store.byStat[statKey] = hash; changed = true; }
      return names;
    },
    save(): void {
      if (!changed) return;
      changed = false;
      try {
        const dir = commonGitDir(vault);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(store));
        renameSync(tmp, file);
      } catch { /* a cache that cannot be written is only slower next time */ }
    },
  };
}

/** A file's SHA-256, kept by its size and time for this process, so a server does not hash every kept file per write. */
const hashes = new Map<string, string>();
export function fileHash(vault: string, path: string, read: () => Buffer | null, hash: (b: Buffer) => string): string | null {
  let stat;
  try { stat = statSync(join(vault, path)); } catch { stat = null; }
  const key = stat ? `${vault}\0${path}\0${stat.size}\0${stat.mtimeMs}` : null;
  if (key && hashes.has(key)) return hashes.get(key)!;
  const bytes = read();
  if (bytes === null) return null;
  const h = hash(bytes);
  if (key) hashes.set(key, h);
  return h;
}

// The seam to the vault copies on each machine, which the vault sync owns (page 213): a joined machine fetches a copy
// of every vault (IH06), Retire machine waits until a machine's copies have synced (IH30), and Retire as gone names the
// time of its last sync (IH33). The real one is the sync's (`syncedCopies`, page 213).

export interface Fetched {
  /** Each vault copy now on the machine's disk. */
  copied: string[];
  /** Each vault that could not be copied: why, and what the machine found at its path instead. */
  failed: { vault: string; path: string; cause: string; found: string }[];
}

export interface VaultCopies {
  /** Fetches a copy of every person's vault onto this machine (IH06), each within its time and until `stop` aborts. */
  fetchAll(machine: string, stop?: AbortSignal): Promise<Fetched>;
  /** How many of a machine's vault copies have changes not synced yet, as it answers within `within` milliseconds; no answer counts as unsynced (IH30). */
  unsynced(machine: string, within: number): Promise<number>;
  /** When a machine's copies last synced, or null when never (IH33). */
  lastSync(machine: string): Promise<Date | null>;
}

/** The fake for tests: it records each fetch, and a test sets what is left unsynced and when each machine last synced. */
export class FakeVaultCopies implements VaultCopies {
  fetched: string[] = [];
  left = new Map<string, number>();
  synced = new Map<string, Date>();
  constructor(private readonly copies: (machine: string) => Fetched = () => ({ copied: [], failed: [] })) {}
  async fetchAll(machine: string): Promise<Fetched> {
    this.fetched.push(machine);
    return this.copies(machine);
  }
  async unsynced(machine: string, _within: number): Promise<number> { return this.left.get(machine) ?? 0; }
  async lastSync(machine: string): Promise<Date | null> { return this.synced.get(machine) ?? null; }
}

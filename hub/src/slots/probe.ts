import { existsSync, readdirSync, readFileSync } from "node:fs";
import { totalmem } from "node:os";
import type { Clock } from "../clock.ts";
import { readProgram } from "../runner.ts";

// The memory seam (SL15 SL26 SL27 SL28): how big a running agent is, how much memory the machine uses in all, and
// whether its system reports memory pressure. The real probe reads what each system documents; tests and
// IMPRNT_HUB_FAKES=1 hand the fake. A reading that fails throws: it is no reading, so the last good one stands.

export interface MemoryProbe {
  /**
   * The memory a process and every process under it use, in bytes, the way the system counts real use; null when it is
   * gone. With `gate`, the process is the Hub's launch gate an engine runs under: its own memory is the Hub's, not the
   * agent's, so only the processes under it count, and none under it is none running.
   */
  tree(pid: number, signal?: AbortSignal, gate?: boolean): Promise<number | null>;
  /** The machine's memory in bytes: all of it, and what is in use now. */
  machine(signal?: AbortSignal): Promise<{ total: number; used: number }>;
  /** Whether the system reports memory pressure now. */
  pressure(signal?: AbortSignal): Promise<boolean>;
}

const KB = 1024;
/** How long a system command has to answer, on the Hub's clock. */
const WITHIN_MS = 10_000;

class NoReading extends Error {
  constructor(what: string) { super(`the system gave no reading of ${what}`); }
}

/** Each process's parent, and its own size in bytes as `size` reads it. */
type Table = Map<number, { parent: number; bytes: () => number }>;

/** The pid given and every process under it. */
function under(table: Table, pid: number): number[] {
  const kids = new Map<number, number[]>();
  for (const [p, row] of table) kids.set(row.parent, [...(kids.get(row.parent) ?? []), p]);
  const out: number[] = [];
  const todo = [pid];
  while (todo.length) {
    const p = todo.pop()!;
    if (out.includes(p)) continue;
    out.push(p);
    todo.push(...(kids.get(p) ?? []));
  }
  return out;
}

/** A process that ended between listing and reading it uses nothing any more; any other failure is no reading. */
const gone = (e: unknown) => ["ENOENT", "ESRCH"].includes((e as { code?: string }).code ?? "");

/** Linux: the processes from `/proc/<pid>/stat`, each sized by the PSS of `/proc/<pid>/smaps_rollup`, which shares a page among the processes that map it. */
function linuxTable(): Table {
  const table: Table = new Map();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      // The command name is in brackets and may hold spaces: the fields after its closing bracket are fixed.
      const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      table.set(Number(name), { parent, bytes: () => {
        let text: string;
        try { text = readFileSync(`/proc/${name}/smaps_rollup`, "utf8"); } catch (e) { if (gone(e)) return 0; throw e; }
        const kb = text.match(/^Pss:\s+(\d+) kB/m)?.[1];
        if (kb === undefined) throw new NoReading(`process ${name}`);
        return Number(kb) * KB;
      } });
    } catch (e) { if (!gone(e)) throw e; }
  }
  return table;
}

/**
 * The system's own probe: Linux by `/proc`, macOS by `ps`, `vm_stat` and `sysctl`, each run through `read`, the
 * runner's, on the Hub's clock.
 */
export function systemProbe(clock: Clock, read: typeof readProgram = readProgram): MemoryProbe {
  const linux = process.platform === "linux";
  const run = async (argv: string[], signal?: AbortSignal): Promise<string> => {
    const out = await read(argv, { env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C" }, clock, withinMs: WITHIN_MS, signal });
    if (out === null) throw new NoReading(argv[0]!);
    return out;
  };
  /** macOS: every process with its parent and resident size, from one `ps`. */
  const macTable = async (signal?: AbortSignal): Promise<Table> => {
    const table: Table = new Map();
    for (const row of (await run(["/bin/ps", "-A", "-o", "pid=,ppid=,rss="], signal)).split("\n")) {
      const [pid, parent, rss] = row.trim().split(/\s+/).map(Number);
      if (Number.isInteger(pid) && Number.isInteger(parent) && Number.isInteger(rss)) table.set(pid!, { parent: parent!, bytes: () => rss! * KB });
    }
    // The table always holds `ps` itself: one without a row is no reading.
    if (!table.size) throw new NoReading("the processes");
    return table;
  };
  return {
    async tree(pid, signal, gate = false) {
      const table = linux ? linuxTable() : await macTable(signal);
      if (!table.has(pid)) return null;
      const counted = under(table, pid).filter((p) => !gate || p !== pid);
      if (!counted.length) return null;
      const bytes = counted.reduce((sum, p) => sum + (table.get(p)?.bytes() ?? 0), 0);
      if (!(bytes > 0)) throw new NoReading(`process ${pid}`);
      return bytes;
    },
    async machine(signal) {
      const total = totalmem();
      let used: number;
      if (linux) {
        // In use: all of it less what the kernel says is available without swapping.
        const info = readFileSync("/proc/meminfo", "utf8");
        const kb = (name: string) => Number(info.match(new RegExp(`^${name}:\\s+(\\d+) kB`, "m"))?.[1] ?? NaN) * KB;
        used = kb("MemTotal") - kb("MemAvailable");
      } else {
        // In use: the active, wired and compressed pages, by the page size vm_stat names.
        const text = await run(["/usr/bin/vm_stat"], signal);
        const page = Number(text.match(/page size of (\d+) bytes/)?.[1] ?? NaN);
        const pages = (name: string) => Number(text.match(new RegExp(`${name}:\\s+(\\d+)`))?.[1] ?? NaN);
        used = (pages("Pages active") + pages("Pages wired down") + pages("Pages occupied by compressor")) * page;
      }
      if (!(total > 0) || !(used > 0)) throw new NoReading("the machine's memory");
      return { total, used };
    },
    async pressure(signal) {
      let level: number;
      if (linux) {
        // PSI: the share of the last 10 seconds some task waited on memory. Raspberry Pi OS boots with it off, so
        // there the kernel's own estimate of memory available without swapping stands in: under a tenth is pressure.
        if (!existsSync("/proc/pressure/memory")) {
          const info = readFileSync("/proc/meminfo", "utf8");
          const kb = (name: string) => Number(info.match(new RegExp(`^${name}:\\s+(\\d+) kB`, "m"))?.[1] ?? NaN);
          const total = kb("MemTotal"), available = kb("MemAvailable");
          if (!(total > 0) || !Number.isFinite(available)) throw new NoReading("memory pressure");
          return available < total / 10;
        }
        level = Number(readFileSync("/proc/pressure/memory", "utf8").match(/^some avg10=([\d.]+)/m)?.[1] ?? NaN);
        if (!Number.isFinite(level)) throw new NoReading("memory pressure");
        return level > 10;
      }
      // 1 is normal, 2 is warning and 4 is critical.
      const text = (await run(["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"], signal)).trim();
      level = /^\d+$/.test(text) ? Number(text) : NaN;
      if (!Number.isFinite(level)) throw new NoReading("memory pressure");
      return level >= 2;
    },
  };
}

export const MB = 1024 * 1024;

/**
 * The fake for tests and IMPRNT_HUB_FAKES=1: each process tree's size by its pid, the machine's memory, and whether it
 * is under pressure, as a test sets them. A pid it was never told about is sized by `each`.
 */
export class FakeProbe implements MemoryProbe {
  sizes = new Map<number, number>();
  /** The size of any process tree not named in `sizes`. */
  each = 300 * MB;
  total = 8192 * MB;
  used = 2048 * MB;
  under = false;
  /** The pids asked about, in order. */
  asked: number[] = [];
  /** Every reading fails, as a system that refuses one does. */
  fails = false;
  /** The pids whose reading fails, as a process the system will not read. */
  failing = new Set<number>();
  private check(): void { if (this.fails) throw new Error("the system refused the reading"); }
  async tree(pid: number): Promise<number | null> {
    this.check();
    this.asked.push(pid);
    if (this.failing.has(pid)) throw new Error("the system refused the reading");
    return this.sizes.get(pid) ?? this.each;
  }
  async machine(): Promise<{ total: number; used: number }> { this.check(); return { total: this.total, used: this.used }; }
  async pressure(): Promise<boolean> { this.check(); return this.under; }
}

import { readdirSync, readFileSync, statfsSync } from "node:fs";
import { cpus, freemem, loadavg, totalmem, type CpuInfo } from "node:os";
import { join } from "node:path";
import type { SQL } from "bun";
import { TOUCH_MS } from "./chat/cards.ts";
import { line } from "./text/catalog.ts";
import type { MachineHealth } from "./store/store.ts";
import { readProgram } from "./runner.ts";
import { systemClock } from "./clock.ts";

// This machine's health for the Machines section (BD24) and Hub health (GF10), read at each check. What
// this machine cannot measure is null. The check adds the runner and agent readings from their runtime records; a
// temperature only an administrator could read is null too, and the chart says it is not measured.

const GB = 1024 ** 3;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** What the machine says of its own state, one reading each; the system's own unless a test hands readings (GF10). */
export interface Gauges {
  /** Each core's times since boot, as the system counts them (os.cpus()). */
  cpus(): CpuInfo[];
  /** Swap in use in GB; null where the system gives none. */
  swap(): Promise<number | null> | number | null;
  /** The hottest sensor in degrees Celsius; null where none can be read without the admin password. */
  temperature(): number | null;
}

/** The CPU's share in use since the last reading, from the cores' own times: busy time over all time. */
let lastCpus: { busy: number; all: number } | null = null;
function cpuPercent(cpus: CpuInfo[]): number | null {
  const sum = cpus.reduce((a, c) => { const t = c.times; const all = t.user + t.nice + t.sys + t.idle + t.irq; return { busy: a.busy + all - t.idle, all: a.all + all }; }, { busy: 0, all: 0 });
  const was = lastCpus;
  lastCpus = sum;
  if (!was || sum.all <= was.all) return null;
  return Math.round(((sum.busy - was.busy) / (sum.all - was.all)) * 1000) / 10;
}

/** Each share says how much is used and how much is left, of its total (X18); used is the total less what is left. */
export async function readHealth(folder: string, g: Gauges = systemGauges): Promise<MachineHealth> {
  const disk = statfsSync(folder);
  const diskTotal = disk.blocks * disk.bsize, diskLeft = disk.bavail * disk.bsize;
  // A CPU's share is measured between two readings: the first of this program takes one a moment after its first.
  if (lastCpus === null) { cpuPercent(g.cpus()); if (g === systemGauges) await Bun.sleep(250); }
  return {
    runner: null,
    memoryUsedGb: round1((totalmem() - freemem()) / GB),
    memoryFreeGb: round1(freemem() / GB),
    memoryTotalGb: round1(totalmem() / GB),
    chatsLoaded: null,
    load: round1(loadavg()[0] ?? 0),
    diskUsedGb: round1((diskTotal - diskLeft) / GB),
    diskFreeGb: round1(diskLeft / GB),
    diskTotalGb: round1(diskTotal / GB),
    temperature: g.temperature(),
    swapUsedGb: await g.swap(),
    cpuPercent: cpuPercent(g.cpus()),
  };
}

/** Swap in use: Linux's own count (proc(5), meminfo), or macOS's (sysctl(8), vm.swapusage: "total = ...M  used = ...M"). */
async function swapUsed(): Promise<number | null> {
  try {
    const info = readFileSync("/proc/meminfo", "utf8");
    const kb = (name: string) => Number(info.match(new RegExp(`^${name}:\\s+(\\d+) kB`, "m"))?.[1] ?? NaN);
    const used = kb("SwapTotal") - kb("SwapFree");
    return Number.isFinite(used) ? round1((used * 1024) / GB) : null;
  } catch { /* not Linux */ }
  if (process.platform !== "darwin") return null;
  // Read without holding up the process that asks, the Board's own check among them (BD17), in its own process group
  // and ended at its deadline.
  const used = (await readProgram(["/usr/sbin/sysctl", "-n", "vm.swapusage"], { env: { LANG: "C" }, clock: systemClock, withinMs: 10_000 }))?.match(/used = ([\d.]+)([MG])/);
  return used ? round1(Number(used[1]) / (used[2] === "G" ? 1 : 1024)) : null;
}

/** The hottest thermal zone Linux gives anyone (sysfs, thermal: temp in millidegrees); null elsewhere, where reading one needs the admin password. */
function hottest(): number | null {
  try {
    const zones = readdirSync("/sys/class/thermal").filter((z) => z.startsWith("thermal_zone"));
    const temps = zones.map((z) => Number(readFileSync(join("/sys/class/thermal", z, "temp"), "utf8")) / 1000).filter((t) => Number.isFinite(t) && t > 0);
    return temps.length ? round1(Math.max(...temps)) : null;
  } catch { return null; }
}

export const systemGauges: Gauges = { cpus, swap: swapUsed, temperature: hottest };

let boot: Promise<string> | null = null;

/**
 * This boot of the machine, the same however its clock is set: macOS's `kern.boottime`, Linux's
 * `/proc/sys/kernel/random/boot_id`. A process group recorded under another boot is gone whatever runs under its number
 * now (CT17). Empty when it cannot be read: then whether a group still runs is not known. Read once, never blocking.
 */
export function bootId(): Promise<string> {
  boot ??= (async () => {
    try {
      if (process.platform === "linux") return (await Bun.file("/proc/sys/kernel/random/boot_id").text()).trim();
      const out = await readProgram(["/usr/sbin/sysctl", "-n", "kern.boottime"], { env: { LANG: "C" }, clock: systemClock, withinMs: 10_000 });
      // `{ sec = 1796012219, usec = 339953 } Mon Nov 30 05:16:59 2026`: the seconds and microseconds only, not the
      // local date written after them, which a change of time zone changes.
      return out?.match(/\{[^}]*\}/)?.[0] ?? "";
    } catch { return ""; }
  })();
  return boot;
}

/** The runner's recent heartbeat and its live process holders, also for the Board (BD24 X19). */
export async function runnerHealth(sql: SQL, machine: string, now: Date): Promise<Pick<MachineHealth, "runner" | "chatsLoaded"> & { at: Date | null; fresh: boolean }> {
  const row = (await sql`select at from in_touch where machine = ${machine}` as { at: Date }[])[0];
  const at = row ? new Date(row.at) : null;
  const fresh = at !== null && now.getTime() - at.getTime() <= TOUCH_MS;
  const count = fresh ? (await sql`select count(distinct pid)::int as n from jobs where machine = ${machine} and stopped_at is null and pid is not null and engine is not null` as { n: number }[])[0]!.n : null;
  return { at, fresh, runner: at === null ? null : line(fresh ? "stateRunning" : "stateOutOfTouch"), chatsLoaded: count };
}

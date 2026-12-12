import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PinnedClock } from "../clock.ts";
import { readProgram } from "../runner.ts";
import { systemProbe } from "./probe.ts";

// The real memory probe's own parts (SL15 SL27): the system commands it runs, through the runner, and what it makes of
// their answers. Nothing here reads the machine's real memory: the commands are stand-ins, or the runner's answer is.

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** The stand-in command, run by Bun with its arguments. */
const COMMAND = [process.execPath, join(import.meta.dir, "test-command.ts")];

/** A command that leaves a child of its own in its process group, and never ends by itself while the test runs. */
function stuck(): { argv: string[]; pids: () => { leader: number; child: number } | null; dir: string } {
  const dir = mkdtempSync("/tmp/imprnt-hub-h5c-probe-");
  const file = join(dir, "pids");
  const pids = () => {
    if (!existsSync(file)) return null;
    const [leader, child] = readFileSync(file, "utf8").trim().split(" ").map(Number);
    return { leader: leader!, child: child! };
  };
  return { argv: [...COMMAND, "stuck", file], pids, dir };
}

/** What a run came to, or that it still runs after a few seconds: a test never waits on it for longer. */
const settled = <T>(p: Promise<T>) => Promise.race([p, Bun.sleep(3_000).then(() => "still running" as const)]);

async function until(ok: () => boolean): Promise<boolean> {
  for (let i = 0; i < 300 && !ok(); i++) await Bun.sleep(10);
  return ok();
}

test("[SL27] a system command the probe runs ends with its whole process group at its deadline on the Hub's clock, and at the runtime's stop, and is no answer", async () => {
  const env = { PATH: "/usr/bin:/bin" };
  for (const how of ["deadline", "stop"] as const) {
    const s = stuck();
    const stop = new AbortController();
    let out: Promise<string | null> | null = null;
    try {
      const clock = new PinnedClock("2026-12-01T09:00:00Z");
      out = readProgram(s.argv, { env, clock, withinMs: 10_000, signal: stop.signal });
      expect(await until(() => s.pids() !== null)).toBe(true);
      const { child } = s.pids()!;
      expect(alive(child)).toBe(true);
      if (how === "deadline") { clock.advance(9_000); await Bun.sleep(100); expect(alive(child)).toBe(true); clock.advance(1_000); } else stop.abort();
      expect(await settled(out)).toBeNull();
      expect(await until(() => !alive(child))).toBe(true);
    } finally {
      // Whatever the test saw, nothing of the command outlives it: its group is ended here too, and the run waited for.
      stop.abort();
      const p = s.pids();
      if (p) for (const pid of [-p.leader, p.child]) if (Math.abs(pid) > 1 && Math.abs(pid) !== process.pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
      await out?.catch(() => null);
      if (p) await until(() => !alive(p.child));
      rmSync(s.dir, { recursive: true, force: true });
    }
  }
  // One that answers in time is read; one that fails is no answer.
  const clock = new PinnedClock("2026-12-01T09:00:00Z");
  expect(await readProgram(["/bin/echo", "4"], { env, clock, withinMs: 10_000 })).toBe("4\n");
  expect(await readProgram([...COMMAND, "fail"], { env, clock, withinMs: 10_000 })).toBeNull();
}, 30_000);

test.if(process.platform === "darwin")("[SL15] a pressure or memory reading the system does not give, or gives in no shape the probe reads, is no reading: it fails, and never reads as no pressure", async () => {
  const clock = new PinnedClock("2026-12-01T09:00:00Z");
  const answering = (out: string | null) => systemProbe(clock, async () => out);
  for (const out of [null, "", "unknown\n"]) {
    await expect(answering(out).pressure()).rejects.toThrow();
    await expect(answering(out).machine()).rejects.toThrow();
    await expect(answering(out).tree(1)).rejects.toThrow();
  }
  expect(await answering("1\n").pressure()).toBe(false);
  expect(await answering("4\n").pressure()).toBe(true);
  const vm = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages active: 10.\nPages wired down: 5.\nPages occupied by compressor: 1.\n";
  expect((await answering(vm).machine()).used).toBe(16 * 16384);
  // A process tree is the sizes of its processes, and a process not running is gone, not no reading.
  const ps = "  10     1   100\n  11    10    50\n  12     1   999\n";
  expect(await answering(ps).tree(10)).toBe(150 * 1024);
  expect(await answering(ps).tree(13)).toBeNull();
});

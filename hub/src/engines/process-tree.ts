import type { Subprocess } from "bun";

/** A Hub-only launch marker: inherited by commands, including detached and reparented ones. */
export const TURN_MARKER = "IMPRNT_HUB_ENGINE_TURN";

// macOS ps(1): -E includes the launch environment, -U selects our real uid, -ww
// avoids truncation, -x includes detached processes. Never log this output: it includes credentials.
// https://keith.github.io/xcode-man-pages/ps.1.html
// Some macOS system executables hide their environment; this scan alone cannot certify
// their termination; the recorded process group is the primary containment boundary.
function scan(marker: string): { pid: number; group: number }[] | null {
  const args = process.platform === "darwin" ? ["-Eww", "-x", "-U", String(process.getuid!())]
    : ["eww", "-u", String(process.getuid!())];
  const p = Bun.spawnSync(["/bin/ps", ...args, "-o", "pid=,pgid=,state=,command="], { env: { PATH: "/usr/bin:/bin", LANG: "C" }, stdout: "pipe", stderr: "ignore", timeout: 2000 });
  if (p.exitCode !== 0) return null;
  const needle = `${TURN_MARKER}=${marker}`;
  return p.stdout.toString().split("\n").flatMap((line) => {
    const row = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!row || row[3]!.startsWith("Z") || !row[4]!.split(/\s+/).includes(needle)) return [];
    const pid = Number(row[1]);
    return pid > 1 && pid !== process.pid ? [{ pid, group: Number(row[2]) }] : [];
  });
}
const marked = (marker: string): number[] | null => scan(marker)?.map((r) => r.pid) ?? null;

/** An empty successful scan proves that no process carries this launch's marker. */
export const markerGone = (marker: string): boolean => marked(marker)?.length === 0;

/** What a saved launch's group number shows now, and so whether the Hub may signal that group. A group is the launch's
 * only while one of its live processes carries the launch's marker: the leader (always the Hub's launch gate, which
 * shows its environment), or once the leader has gone, a member. The kernel keeps a number from new groups only while
 * a group of it exists, so a gone leader proves nothing: its number may since be another group's, whose own leader went.
 * - `launch`: the leader lives and carries the marker.
 * - `orphaned`: the leader has gone and a member of its group carries the marker, so the group is still the launch's.
 * - `gone`: the leader has gone and no member shows the marker; the group, if any, is never signalled.
 * - `other`: a live leader without the marker took a number the launch's group had freed.
 * - `unknown`: a failed scan or an unreaped leader shows nothing. */
export function launchLeader(pid: number, marker: string): "launch" | "orphaned" | "gone" | "other" | "unknown" {
  const members = (): "orphaned" | "gone" | "unknown" => {
    const rows = scan(marker);
    return rows === null ? "unknown" : rows.some((r) => r.group === pid && r.pid !== pid) ? "orphaned" : "gone";
  };
  if (leaderGone(pid)) return members();
  const rows = scan(marker);
  if (rows === null) return "unknown";
  if (rows.some((r) => r.pid === pid)) return "launch";
  const state = Bun.spawnSync(["/bin/ps", "-o", "state=", "-p", String(pid)], { env: { PATH: "/usr/bin:/bin", LANG: "C" }, stdout: "pipe", stderr: "ignore", timeout: 2000 }).stdout.toString().trim();
  if (leaderGone(pid)) return members();
  return state && !state.startsWith("Z") ? "other" : "unknown";
}

/** Once the engine exits, end its group before waiting for pipes its children may hold open.
 * Then sweep escaped children by inherited marker; release ownership only after a successful empty scan. */
export function reapTree(child: Subprocess<any, any, any>, marker: string): Promise<void> {
  return child.exited.then(async () => {
    endGroup(child.pid);
    await groupGone(child.pid);
    await sweepMarker(marker);
  });
}
/** Sweep escaped children too, including after a restart has lost their ancestry. */
export async function sweepMarker(marker: string): Promise<void> {
  for (;;) {
    const pids = marked(marker);
    // A failed observation proves nothing: keep ownership until a scan succeeds.
    if (pids === null) { await Bun.sleep(1000); continue; }
    if (!pids.length) return;
    for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* a fresh scan must establish its exit */ }
    await Bun.sleep(10);
  }
}

/** Allow commands to finish their TERM handlers before forcibly ending the remaining group. */
const GRACE_MS = 500;
const ENDING = new Map<number, Promise<void>>();
const validGroup = (pid: number) => Number.isInteger(pid) && pid > 1 && pid !== process.pid;

/** An uncertain observation retains ownership; only ESRCH proves that the group is gone. */
function exists(pid: number): boolean {
  try { process.kill(-pid, 0); return true; }
  catch (e) { return (e as { code?: string }).code !== "ESRCH"; }
}

/** Read-only proof of an absent group, including when its boot was not readable. */
export const groupAbsent = (pid: number): boolean => validGroup(pid) && !exists(pid);

/** End the entire group, even after its leader exits while a descendant keeps its pipes open. */
export function killGroup(child: Subprocess<any, any, any>): void { endGroup(child.pid); }

/** One TERM/grace/KILL sequence per group. Repeated Stop and exit notifications share its deadline. */
export function endGroup(pid: number): void {
  if (!validGroup(pid) || ENDING.has(pid)) return;
  // Capture detached command groups while ancestry is still available; the marker sweep also finds
  // escaped children after reparenting. The engine's own group needs neither ancestry nor environment.
  const groups = [pid, ...startedGroups(pid)];
  const signal = (sig: "SIGTERM" | "SIGKILL") => {
    for (const group of groups) try { process.kill(-group, sig); } catch { /* a fresh observation proves exit */ }
  };
  signal("SIGTERM");
  ENDING.set(pid, (async () => {
    const deadline = performance.now() + GRACE_MS;
    while (groups.some(exists) && performance.now() < deadline) await Bun.sleep(10);
    if (groups.some(exists)) signal("SIGKILL");
    // Never release a job or folder just because a wait expired.
    while (groups.some(exists)) await Bun.sleep(10);
  })());
}

/** Resolve only when every group captured by its shutdown has gone. */
export async function groupGone(pid: number): Promise<void> {
  if (!validGroup(pid)) return;
  const ending = ENDING.get(pid);
  if (ending) { await ending; if (ENDING.get(pid) === ending) ENDING.delete(pid); }
  else while (exists(pid)) await Bun.sleep(10);
}

/** A recorded leader is absent only when the operating system explicitly says so. */
export function leaderGone(pid: number): boolean {
  if (!validGroup(pid)) return false;
  try { process.kill(pid, 0); return false; }
  catch (e) { return (e as { code?: string }).code === "ESRCH"; }
}

/** The process groups of every process a process started, at any depth, other than its own group. */
function startedGroups(pid: number): number[] {
  const table = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,pgid="], { env: { PATH: "/usr/bin:/bin", LANG: "C" }, stdout: "pipe", stderr: "ignore", timeout: 2000 }).stdout.toString();
  const rows = table.split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 3 && r.every(Number.isFinite));
  const below = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [p, parent] of rows) if (below.has(parent!) && !below.has(p!)) { below.add(p!); grew = true; }
  }
  return [...new Set(rows.filter(([p, , g]) => p !== pid && below.has(p!) && g !== pid && g! > 1).map(([, , g]) => g!))];
}

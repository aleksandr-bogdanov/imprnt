import { versionProblem } from "../program-versions.ts";
import { said } from "../text/said.ts";
import type { Said } from "../store/store.ts";
import type { SQL } from "bun";
import { line, type Line, type LineKey } from "../text/catalog.ts";
import { startProgram, type Running } from "../runner.ts";
import { ownConnection, restic, workFailed, workOk, type BackupDeps, type Dest } from "./copy.ts";
import { addSections, ARCHIVES, BACKUP_DIR, configText, inUse, makeKeys, sections, writeRecovery } from "./keys.ts";
import { installTools, toolEnv, toolPath } from "./programs.ts";
import { readSettings } from "../settings/settings.ts";

// Where the archives go (BK18 BK20 BK22 BK35 BK39). A person picks from a list: the remotes in the Hub's own rclone
// config and Yandex Disk, which rclone signs in to with a link the Board shows. Nothing is typed. The tools the backup
// needs are installed first, before anything else, on every machine that copies. One press sets the backup up: it
// makes the two keys, makes both archives at the destination and ends by showing the recovery file. A destination
// picked while another is active runs beside it until it holds a good copy of every archive from every machine; then
// the old one stops, and its copies stay there. The household has one active destination and at most one on trial,
// decided one press at a time.

/** Yandex Disk's remote in the Hub's rclone config, made by its sign-in. */
export const YANDEX = "yandex";

export interface Choice { remote: string; name: string; ready: boolean }

/** The list a person picks from (BK18): every remote of the Hub's own rclone config, read from it, and Yandex Disk. */
export function destinationList(d: Pick<BackupDeps, "home">): Choice[] {
  const names = [...sections(configText(d.home)).keys()];
  const out: Choice[] = names.filter((n) => n !== YANDEX).map((n) => ({ remote: n, name: n, ready: true }));
  out.push({ remote: YANDEX, name: line("backupYandex"), ready: names.includes(YANDEX) });
  return out;
}

/** The archives at a destination: made when not there yet (restic, "init"). */
async function makeArchives(d: BackupDeps, dest: Pick<Dest, "remote">, signal?: AbortSignal): Promise<boolean> {
  for (const a of ARCHIVES) {
    if ((await restic(d, dest, a, ["cat", "config"], signal)).code === 0) continue;
    if ((await restic(d, dest, a, ["init"], signal)).code !== 0) return false;
  }
  return true;
}

export type SetUp = { ok: true; recovery: string; switching: boolean } | { ok: false; line: Line };

/** A lock one setup press, or the switch, holds while it decides which destination is active and which on trial. */
export const SETUP_LOCK = 214_022;

/**
 * One press (BK20 BK19 BK22 BK39): the tools, the keys, both archives at the picked destination, and the recovery file
 * it ends by showing. With another destination active, the picked one runs beside it until the switch is done. A
 * failure stays on the Backup page with its Retry, which presses it again (BK21).
 */
export async function setUp(d: BackupDeps, pick: string, signal?: AbortSignal): Promise<SetUp> {
  const s = readSettings(d.home.settings).settings;
  const failed = async (reason: LineKey | Said): Promise<SetUp> => {
    const words = typeof reason === "string" ? { key: reason } : reason;
    await workFailed(d.sql, s, d.machine, "setup", words, d.clock.now(), { args: { destination: pick }, action: pick });
    return { ok: false, line: line("backupSetUpFailed", { reason: said(words) }) };
  };
  const tools = await installTools(d, signal);
  if (tools !== true) return await failed(tools || ((await versionProblem(d.programs, "restic"))?.what ?? "backupToolsMissing"));
  const choice = destinationList(d).find((c) => c.remote === pick);
  if (!choice?.ready) return { ok: false, line: line("backupNotListed") };
  if (!makeKeys(d.home)) return await failed("backupReasonKeyLost");
  const remote = `${pick}:${BACKUP_DIR}`;
  if (!(await makeArchives(d, { remote }, signal))) return await failed("backupReasonUnreachable");
  const own = ownConnection(d);
  try {
    const pid = Number((await own`select pg_backend_pid() as pid`)[0].pid);
    await own.begin(async (tx) => {
      signal?.throwIfAborted();
      // Keep setup presses in the lock's queue. Cancel the server's wait through a separate connection, since the
      // driver's query cancellation can itself wait on this connection's pending lock.
      let cancelling = Promise.resolve();
      const cancel = () => { cancelling = d.sql`select pg_cancel_backend(${pid})`.then(() => {}).catch(() => {}); };
      signal?.addEventListener("abort", cancel, { once: true });
      try { await tx`select pg_advisory_xact_lock(${SETUP_LOCK})`; }
      finally { signal?.removeEventListener("abort", cancel); await cancelling; }
      signal?.throwIfAborted();
      const now = await tx`select remote, state from backup_destinations where state in ('active', 'trial')` as { remote: string; state: string }[];
      if (now.some((x) => x.remote === remote)) return;
      // One switch at a time: a destination picked while another waits takes its place.
      await tx`update backup_destinations set state = 'stopped', stopped_at = ${d.clock.now()} where state = 'trial'`;
      await tx`insert into backup_destinations (remote, name, state, picked_at) values (${remote}, ${choice.name}, ${now.some((x) => x.state === "active") ? "trial" : "active"}, ${d.clock.now()})`;
    });
  } finally { await own.close({ timeout: 0 }).catch(() => {}); }
  await workOk(d.sql, d.machine, "setup", d.clock.now(), pick);
  const recovery = await writeRecovery(d.home, d.sql);
  return { ok: true, recovery: recovery ?? "", switching: (await inUse(d.sql)).some((x) => x.state === "trial") };
}

/** The switch as the Backup page says it, or null (BK22). */
export async function switchLine(sql: SQL): Promise<Line | null> {
  const all = await sql`select id, name, state, switched_from from backup_destinations order by id` as { id: number; name: string; state: string; switched_from: number | null }[];
  const active = all.find((x) => x.state === "active");
  const trial = all.find((x) => x.state === "trial");
  if (active && trial) return line("backupSwitching", { new: trial.name, old: active.name });
  const from = active?.switched_from ? all.find((x) => Number(x.id) === Number(active.switched_from)) : undefined;
  return active && from ? line("backupSwitched", { new: active.name, old: from.name }) : null;
}

/** Yandex Disk's sign-in as the Board holds it while it runs: rclone's own link, and how it ended. */
export interface SignIn { action: string; run: Running; link: string | null; state: "waiting" | "done" | "failed"; finished: Promise<void> }

/**
 * Yandex Disk's sign-in (BK18): rclone's own authorize, which prints a link on the main machine's own address and,
 * once the person allowed it, the token, which goes into the Hub's rclone config only (rclone docs, "Remote Setup").
 * The person's browser may be on another machine, where that address is its own: so the Board serves the link and
 * relays the address the browser ends on back to rclone (`relayYandex`). `ended` hears how it ended.
 */
export function startYandex(d: Pick<BackupDeps, "home" | "programs" | "clock">, ended: (ok: boolean) => void | Promise<void>, action: string): SignIn | null {
  const program = toolPath(d.programs, "rclone");
  if (!program) return null;
  const env = toolEnv(d.home, d.programs);
  const s: SignIn = { action, run: startProgram([program, "authorize", YANDEX, "--auth-no-open-browser"], { cwd: env.HOME!, env }), link: null, state: "waiting", finished: Promise.resolve() };
  const stopTimer = d.clock.every(30 * 60_000, () => s.run.end());
  let text = "";
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const dec = new TextDecoder();
    for await (const chunk of stream) {
      text += dec.decode(chunk, { stream: true });
      s.link ??= text.match(/http:\/\/127\.0\.0\.1:\d+\/auth\?\S+/)?.[0] ?? null;
    }
  };
  s.finished = Promise.all([...s.run.output.map(read), s.run.exited]).then(async ([, , code]) => {
    const token = text.match(/--->\s*(\{[\s\S]*?\})\s*<---End paste/)?.[1];
    if (code !== 0 || !token) { s.state = "failed"; await ended(false); return; }
    addSections(d.home, new Map([[YANDEX, `[${YANDEX}]\ntype = yandex\ntoken = ${token.replace(/\s+/g, "")}\n`]]));
    s.state = "done";
    await ended(true);
  }).catch(async () => { s.state = "failed"; await ended(false); }).finally(stopTimer);
  return s;
}

/** Where rclone's sign-in listens on this machine, from its link. */
const listening = (s: SignIn) => s.link?.match(/^(http:\/\/127\.0\.0\.1:\d+)\//)?.[1] ?? null;

/** The Board's link: rclone's own, asked here on the main machine, whose answer sends the browser on to Yandex. */
export async function yandexLink(s: SignIn | null): Promise<string | null> {
  if (s?.state !== "waiting" || !s.link) return null;
  try {
    const res = await fetch(s.link, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    const to = res.headers.get("location");
    return to && /^https:\/\//.test(to) ? to : null;
  } catch { return null; }
}

/**
 * The address the person's browser ended on after allowing, which on another machine reaches nothing: its query is
 * handed to rclone where it listens on the main machine (rclone docs, "Remote Setup"). Whether rclone took it.
 */
export async function relayYandex(s: SignIn | null, address: string, signal?: AbortSignal): Promise<boolean> {
  const at = s?.state === "waiting" ? listening(s) : null;
  let query: string;
  try { query = new URL(address.trim()).search; } catch { return false; }
  if (!at || !/[?&]code=/.test(query)) return false;
  try { return (await fetch(`${at}/${query}`, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) })).ok; } catch { return false; }
}

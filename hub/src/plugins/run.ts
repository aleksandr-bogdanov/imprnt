import { lastDailyTime } from "../daily.ts";
import { readSettings } from "../settings/settings.ts";
import { settleWarnings, type Finding } from "../store/store.ts";
import type { Job, PluginDeps, RunDeps } from "./plugin.ts";
import { brokenPlugins, plugins, pluginsOn, type Loaded } from "./registry.ts";

// The plugins at work on the main machine (PG03 PG08): each one switched on has its tick, and its scheduled work when its
// time has come. What goes wrong in one is written in the log and on Status, and stops neither the others nor the Hub.

type Once = (key: string, work: () => Promise<unknown>) => void;

export class PluginRuns {
  private readonly started = new Map<string, { tick(once: Once): Promise<void> } | null>();
  /** Why a plugin's work last failed, by plugin and work, until it runs well again. */
  private readonly failed = new Map<string, { p: Loaded; work: string; why: string }>();
  private shown = "";
  private freed = false;
  constructor(private readonly d: Omit<RunDeps, "id">) {}

  async tick(once: Once): Promise<void> {
    const on = pluginsOn(this.d.home.settings);
    // A press whose work a stop cut off holds its message for nobody: it can be pressed again.
    if (!this.freed) { await this.d.sql`update questions set subject = subject - 'busy' where state = 'open' and plugin is not null and subject ? 'busy'`; this.freed = true; }
    for (const p of on) {
      const d: RunDeps = { ...this.d, id: p.id };
      if (!this.started.has(p.id)) this.started.set(p.id, p.start?.(d) ?? null);
      const own: Once = (key, work) => once(`${p.id}:${key}`, work);
      await this.watched(p, "", async () => { await this.started.get(p.id)?.tick(own); });
      for (const j of p.jobs ?? []) if (await this.due(p.id, j)) own(`job:${j.name}`, () => this.watched(p, j.name, () => j.run(d)));
    }
    for (const [key, f] of this.failed) if (!on.includes(f.p)) this.failed.delete(key);
    await this.warn();
  }

  private async watched(p: Loaded, work: string, run: () => Promise<void>): Promise<void> {
    const key = `${p.id}:${work}`;
    try { await run(); this.failed.delete(key); } catch (e) {
      if (this.d.signal.aborted) return;
      const why = String((e as Error)?.message ?? e);
      if (this.failed.get(key)?.why !== why) this.d.log.write("error", "logPluginFailed", { plugin: p.name, reason: why });
      this.failed.set(key, { p, work, why });
    }
  }

  /** Whether work is due, marking that it ran. Daily work first seen after its time waits for the next day: it missed nothing. */
  private async due(plugin: string, j: Job): Promise<boolean> {
    const { sql, clock, home } = this.d, now = clock.now();
    const [last] = await sql`select ran_at from plugin_runs where plugin = ${plugin} and job = ${j.name}` as { ran_at: Date }[];
    const from = "at" in j ? lastDailyTime(now, j.at, readSettings(home.settings).settings.timeZone).at : new Date(now.getTime() - j.every * 60_000);
    if (last && new Date(last.ran_at) > from) return false;
    await sql`insert into plugin_runs (plugin, job, ran_at) values (${plugin}, ${j.name}, ${now}) on conflict (plugin, job) do update set ran_at = excluded.ran_at`;
    return last !== undefined || "every" in j;
  }

  /** Brings Status to what is wrong now, when that changed. */
  private async warn(): Promise<void> {
    const findings: Finding[] = [
      ...brokenPlugins().map(({ id, why }): Finding => ({ kind: "plugin-broken", subject: id, what: { key: "pluginBrokenWhat", slots: { plugin: id, reason: why } }, todo: { key: "pluginBrokenTodo" }, facts: [] })),
      ...[...this.failed.values()].map(({ p, work, why }): Finding => ({ kind: "plugin-failed", subject: `${p.id}/${work}`,
        what: work ? { key: "pluginJobFailedWhat", slots: { plugin: p.name, work, reason: why } } : { key: "pluginFailedWhat", slots: { plugin: p.name, reason: why } }, todo: { key: "pluginFailedTodo" }, facts: [] })),
    ];
    // The warnings of a plugin that was switched off, or is gone, say nothing true any more.
    const off = plugins().filter((p) => !pluginsOn(this.d.home.settings).includes(p)).flatMap((p) => Object.keys(p.warnings ?? {}).length ? [p.id] : []);
    const now = JSON.stringify([findings, off]);
    if (now === this.shown) return;
    await settleWarnings(this.d.sql, this.d.machine, ["plugin-broken", "plugin-failed"], findings, this.d.clock.now());
    for (const id of off) await this.d.sql`delete from warnings where machine = ${this.d.machine} and starts_with(kind, ${id + "-"})`;
    this.shown = now;
  }
}

export const depsFor = (d: Omit<PluginDeps, "id">, id: string): PluginDeps => ({ ...d, id });

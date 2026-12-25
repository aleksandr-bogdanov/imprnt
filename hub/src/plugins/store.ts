import type { SQL } from "bun";
import { readValue, removeSecret, setSecret, writeValue } from "../secrets/store.ts";
import type { Field, PluginDeps } from "./plugin.ts";

// What the Hub keeps for any plugin and person: its secrets and its simple settings (PG06 PG09).

/** A plugin's own secret of a person, held by the main machine and shown to nobody (PG09). */
export const secretOf = (plugin: string, person: number, name: string | number): string => `plugins/${plugin}/${person}/${name}`;
export const readSecret = (d: Pick<PluginDeps, "home" | "id">, person: number, name: string | number): string | null => readValue(d.home, secretOf(d.id, person, name));
export async function keepSecret(d: PluginDeps, person: number, name: string | number, value: string): Promise<void> {
  const at = secretOf(d.id, person, name);
  await setSecret(d.sql, d.home, d.machine, at, () => writeValue(d.home, at, value), "board", d.clock.now());
}
/** Forgets a secret, in one step with `also`. */
export async function dropSecret(d: PluginDeps, person: number, name: string | number, also: (tx: SQL) => Promise<void> = async () => {}): Promise<void> {
  const at = secretOf(d.id, person, name);
  await removeSecret(d.sql, d.home, d.machine, at, also);
  await d.sql`delete from secrets where name = ${at}`;
}

/** What a person set in a plugin's simple settings; a switch is "on" or "". Its secrets are read with `readSecret`. */
export async function settingsOf(d: Pick<PluginDeps, "sql" | "id">, person: number): Promise<Record<string, string>> {
  const rows = await d.sql`select name, value from plugin_settings where plugin = ${d.id} and person = ${person}` as { name: string; value: string }[];
  return Object.fromEntries(rows.map((r) => [r.name, r.value]));
}
export async function saveFields(d: PluginDeps, person: number, fields: Field[], text: (name: string) => string): Promise<void> {
  for (const f of fields) {
    const value = text(f.name);
    if (f.kind === "secret") { if (value) await keepSecret(d, person, f.name, value); continue; }
    await d.sql`insert into plugin_settings (plugin, person, name, value) values (${d.id}, ${person}, ${f.name}, ${value}) on conflict (plugin, person, name) do update set value = excluded.value`;
  }
}

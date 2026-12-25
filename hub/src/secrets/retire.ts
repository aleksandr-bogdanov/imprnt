import type { SQL } from "bun";
import type { Home } from "../home.ts";
import type { MachineRow } from "../machines/machines.ts";
import { listed, toGeneral } from "../chat/posts.ts";
import { readSettings } from "../settings/settings.ts";
import { raiseIn, type Said, type WarningSaid } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { entries } from "./list.ts";
import { kindOf } from "./store.ts";

// A retired machine's secrets (SE16 SE20): what it held is named from the list before its rows go. What only a
// provider can end is what the provider made, a plan login signed in there or a key; what the Hub made, its database
// login and its key for the vault copies, the Hub ends itself.

/** What a machine held, as the list shows it: every secret, and those only their provider can end. */
export interface Held { all: string[]; provider: string[]; providerNames: string[]; ended: string[] }

/**
 * What only a provider can end: a plan login signed in there, a key a person typed, the backup's destination login
 * (SE16); and the backup keys, which only new ones end. What the Hub made for one machine alone, it ends itself.
 */
const PROVIDER = new Set(["plan-login", "key", "tool-key", "tool-login", "bot", "backup-key", "backup-login", "plugin-secret"]);

export async function heldOn(sql: SQL, home: Home, machine: string): Promise<Held> {
  const main = (await sql`select machine from machines where kind = 'main' limit 1` as { machine: string }[])[0]?.machine ?? machine;
  const list = (await entries(sql, home, readSettings(home.settings), main)).filter((e) => e.holder === machine && e.setAt !== null);
  const theirs = list.filter((e) => PROVIDER.has(kindOf(e.name) ?? ""));
  return {
    all: list.map((e) => e.what),
    provider: theirs.map((e) => e.what),
    providerNames: theirs.map((e) => e.name),
    ended: list.filter((e) => !PROVIDER.has(kindOf(e.name) ?? "")).map((e) => e.what),
  };
}

/** What a person can do about each secret a gone machine held, and what the Hub already ended, in plain words (SE20). */
function todoOf(held: Held): string {
  const out = held.providerNames.map((n, i) => {
    const k = kindOf(n);
    if (k === "backup-key") return line("goneTodoBackupKeys");
    return line(k === "plan-login" || k === "tool-login" || k === "backup-login" ? "goneTodoLogin" : "goneTodoKey", { secret: held.provider[i]! });
  });
  return listed([...(held.ended.length ? [line("goneTodoEnded", { secrets: listed(held.ended) })] : []), ...new Set(out)]);
}

/**
 * Retired as gone (SE20): one warning on the Board, under the main machine so it outlives the machine's own, and one
 * line in each person's General, both naming everything it held, which of it the Hub already ended, and what a person
 * can do about the rest; it stays until Seen. Nothing else changes by itself.
 */
export async function goneWarning(tx: SQL, row: MachineRow, held: Held, at: Date): Promise<void> {
  const main = (await tx`select machine from machines where kind = 'main' limit 1` as { machine: string }[])[0]?.machine ?? row.machine;
  const secrets = listed(held.all);
  const todo = todoOf(held);
  const what: WarningSaid = { key: "secretGoneWhat", slots: { machine: row.name, secrets } };
  if (!(await raiseIn(tx, main, { kind: "secrets-gone", subject: row.machine, what, todo: { key: "secretGoneTodo", slots: { todo } }, facts: [] }, at))) return;
  for (const p of await tx`select id from people order by id` as { id: number }[]) {
    await toGeneral(tx, {}, Number(p.id), "lineSecretsGone", { machine: row.name, secrets, todo }, at);
  }
}

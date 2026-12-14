import type { SQL } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import { linkFree, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { askSync } from "../sync/requests.ts";
import { sharedFolder, vaultPath } from "../sync/copies.ts";
import { line, type Line } from "../text/catalog.ts";
import { runCore, zoneJob } from "../zone/core.ts";
import { cardIn } from "../zone/join.ts";
import { namePeople, people, RULES_FILE } from "../zone/rules.ts";
import { freeName, generalName, nameKey } from "./names.ts";
import { entryChat, listed } from "./posts.ts";

// A person's name (IH26 BD60): what people read, never what names anything of theirs, which their id does. The install
// and Add a person take it, and a rename on the Board writes it again everywhere the Hub wrote it.

/** The longest name a person may have, in characters. */
const NAME_MOST = 100;

/** A name as typed: one line, trimmed, at most 100 characters, not starting with a dash; null when it is none. */
export function personName(typed: string): string | null {
  const name = typed.trim();
  // A leading dash would reach Core's command line as a flag.
  return name && !/[\r\n]/.test(name) && !name.startsWith("-") && [...name].length <= NAME_MOST ? name : null;
}

export interface RenameDeps { home: Home; programs: Machine; clock: Clock; machine: string; hub: { bun: string } }

/**
 * Renames a person everywhere the Hub wrote their name: the store, their Telegram General while it has the name the Hub
 * gave it (CH58), their vault's person and card through Core (SU15), and the zone's list of people (SZ04). The store
 * changes first; each later step is done again by a later press until it took, so a rename cut short is finished by
 * pressing again. What the press says, or null for no such person.
 */
export async function renamePerson(d: RenameDeps, sql: SQL, person: number, typed: string): Promise<Line | null> {
  const to = personName(typed);
  if (!to) return line("personNotRenamed", { reason: line("personNameBad") });
  // One at a time with Add a person, on the caller's own connection, so a person's name and the zone's list of people
  // are never written by two presses at once (BD49).
  await sql`select pg_advisory_lock(hashtext('add-person'))`;
  try {
    const from = (await sql`select name from people where id = ${person}` as { name: string }[])[0]?.name;
    if (from === undefined) return null;
    const changed: Line[] = [];
    const left: Line[] = [];
    const generals = await sql.begin(async (tx) => {
      await tx`update people set name = ${to} where id = ${person}`;
      if (from === to) return [];
      // A General renamed by hand keeps its name; one with the name the Hub gave it, its free number included, follows.
      const given = generalName(from);
      const ours = (name: string) => name === given || (name.startsWith(`${given} `) && /^\d+$/.test(name.slice(given.length + 1)));
      const renamed: string[] = [];
      for (const c of await tx`select id, name from chats where person = ${person} and general and platform = 'telegram' order by id` as { id: number; name: string }[]) {
        if (!ours(c.name)) continue;
        const name = await freeName(tx, generalName(to), c.id);
        await tx`update chats set name = ${name}, name_key = ${nameKey(name)} where id = ${c.id}`;
        renamed.push(name);
      }
      return renamed;
    });
    if (from !== to) changed.push(line("renamedPeople"));
    for (const chat of generals) changed.push(line("renamedGeneral", { chat }));

    // The vault's person, and its card wherever it is, in one change of Core's.
    const vault = vaultPath(d.home, person);
    const zone = sharedFolder(d.home, vault);
    // The name the vault had, which a press that finishes a rename cut short names as the old one.
    const was = vaultPerson(d.home, vault);
    if (existsSync(join(vault, ".git"))) {
      // As a job of their General, as every other Core run on a vault outside a turn is, so it waits its turn there (CH17).
      const chat = await entryChat(sql, person);
      const run = chat && await zoneJob({ sql, clock: d.clock, machine: d.machine }, Number(chat.id), line("renameJob"), (signal) =>
        runCore({ home: d.home, programs: d.programs, bun: d.hub.bun, clock: d.clock }, person, ["settings", "person", to, "--vault", vault], signal));
      const r = run?.done;
      if (!r || r.code !== 0) left.push(line("renameVaultLeft"));
      else if (r.out.includes(`person is now ${to}.`)) {
        changed.push(line("renamedVault"));
        if (zone && cardIn(d.home, join(vault, zone, "people"), to)) changed.push(line("renamedCard"));
        else if (cardIn(d.home, join(vault, "wiki", "people"), to)) changed.push(line("renamedOwnCard"));
      }
      // A card Core did not find, as in a copy of the zone it may not write, keeps the old name: said, never guessed at.
      if (r?.code === 0 && zone && was && was !== to && cardIn(d.home, join(vault, zone, "people"), was)) left.push(line("renameCardLeft"));
      await askSync(sql, d.machine, `vault:${person}`);
    }

    // The zone's list of people, in every copy, once there is a zone: read before and after from the first copy there is.
    const rules = async () => {
      for (const p of await people(sql)) {
        const copy = vaultPath(d.home, p.id);
        const folder = sharedFolder(d.home, copy);
        const file = folder ? join(copy, folder, RULES_FILE) : null;
        if (file && linkFree(d.home.root, file, "file") === "ok") return readFileSync(file, "utf8");
      }
      return null;
    };
    const before = await rules();
    if (before !== null) {
      if (!(await namePeople(d.home, sql, d.programs, d.machine))) left.push(line("renameRulesLeft"));
      else if (await rules() !== before) changed.push(line("renamedRules"));
    }

    if (!changed.length && !left.length) return line("personRenameSame", { person: to });
    const words = { old: from === to && was ? was : from, new: to, changed: changed.length ? listed(changed) : line("renamedNothing") };
    return left.length ? line("personRenamedPart", { ...words, left: listed(left) }) : line("personRenamed", words);
  } finally { await sql`select pg_advisory_unlock(hashtext('add-person'))`; }
}

/** The vault's person as its settings name it, or null when they cannot be read. */
function vaultPerson(home: Home, vault: string): string | null {
  const file = join(vault, ".imprnt", "settings.json");
  if (linkFree(home.root, file, "file") !== "ok") return null;
  try {
    const person = (JSON.parse(readFileSync(file, "utf8")) as { person?: unknown }).person;
    return typeof person === "string" ? person : null;
  } catch { return null; }
}

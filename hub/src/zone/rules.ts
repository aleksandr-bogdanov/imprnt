import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkFree, writeInHome, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { referenceOf, sharedFolder, vaultPath } from "../sync/copies.ts";
import { holdingVault, openRepo } from "../sync/git.ts";
import { askSync } from "../sync/requests.ts";

// The zone's rules (SZ07 SZ04 SZ15): `_rules.md` at the zone's top, written by the Hub, which Core passes on to the
// model with a refusal that asks where a new note goes, without reading its meaning (RL22). It holds the household's
// people, the rule text and the language. They change only on the Board, with a yes and a line to every person.

export const RULES_FILE = "_rules.md";

/** The rule text a household starts with (SZ04), page 221's word for word. */
export const RULE_TEXT = `You decide where one note from a person's private vault belongs: "household" (the shared zone of the household named above) or "personal" (the writer's own notes). Judge the note by its subject. A lesson, mistake, how-to, purchase or article counts as its subject.

Go through these in order and stop at the first that fits:
1. A gift idea or surprise for a member: personal.
2. Any member's person card, the writer's included: household. Anything about a child of the household: household.
3. A fact about another member, not the writer, such as their health, plans or job: household.
4. The writer's job, employer, colleagues and clients; the writer's own earnings, such as royalties; the writer's hobbies, music, writing, gadgets, body and health; their beliefs, opinions and friends; software the writer builds for other people, even about households: personal.
5. Money, savings, pension, taxes, insurance, benefits, bank, official papers or residence of any member; the home, bills, appliances and chores; the cars; family photos; the household's bookkeeping and its tools; the landlord, insurers, advisers, doctors, lawyers and authorities the family uses: household.
6. Anything else: personal.

Answer "mixed" only for a note that clearly holds both kinds and should be split.`;

/** The language shared notes are written in unless the household picks another (SZ15). */
export const LANGUAGE = "English";

export interface ZoneRules { people: string[]; text: string; language: string }

/** Where the rule text and the language start and end in the file: marks no text a household writes holds, so any heading of its own stays part of it (SZ07). */
const TEXT = ["<!-- rule text -->", "<!-- end of rule text -->"] as const;
const LANG = ["<!-- language -->", "<!-- end of language -->"] as const;

/**
 * The file's text: the household's people above the rule text (SZ04), then the language, which is part of what the
 * model reads (SZ15), and who said a fact about another member (SZ37).
 */
export function rulesFile(r: ZoneRules): string {
  return [
    "# Rules for shared notes", "",
    "## People", "", `The household: ${r.people.join(", ")}.`, "",
    "## Rule text", "", TEXT[0], r.text.trim(), TEXT[1], "",
    "## Language", "", LANG[0], r.language.trim(), LANG[1], "",
    `Write every shared note in ${r.language.trim()}. Never translate data such as numbers, contract text and tables.`,
    "Next to a fact one member tells about another member, record who said it and when: mark it told when you save it.", "",
  ].join("\n");
}

/** The rule text and the language a rules file holds, whole, between their marks; the defaults for a part it lacks. */
export function readRulesFile(text: string): { text: string; language: string } {
  const part = ([open, close]: readonly [string, string]) => {
    const at = text.indexOf(`${open}\n`);
    const end = text.indexOf(`\n${close}`, at);
    return at < 0 || end < 0 ? undefined : text.slice(at + open.length + 1, end).trim();
  };
  return { text: part(TEXT) || RULE_TEXT, language: part(LANG)?.split("\n")[0]?.trim() || LANGUAGE };
}

/** What a rules preview was shown from: a fingerprint of the rule text and the language, which a yes must still find (SZ07 AP19). */
export const rulesVersion = (r: { text: string; language: string }) => createHash("sha256").update(`${r.text.trim()}\0${r.language.trim()}`).digest("hex").slice(0, 16);

/** The household's people, in the order they joined, as the rules name them above the rule text (SZ04). */
export async function people(sql: SQL): Promise<{ id: number; name: string }[]> {
  return (await sql`select id, name from people order by added_at, id` as { id: number; name: string }[]).map((p) => ({ id: Number(p.id), name: p.name }));
}

/** The zone's rules as the first person's copy holds them on this machine, or null when there is no zone. */
export async function currentRules(home: Home, sql: SQL): Promise<{ text: string; language: string } | null> {
  for (const p of await people(sql)) {
    const vault = vaultPath(home, p.id);
    const folder = sharedFolder(home, vault);
    const file = folder ? join(vault, folder, RULES_FILE) : null;
    if (file && linkFree(home.root, file, "file") === "ok") return readRulesFile(readFileSync(file, "utf8"));
  }
  return null;
}

/**
 * Writes the rules into every person's copy of the zone on this machine and commits each, with the copy to itself as
 * the sync holds it, then asks the sync to send them: every person's next save reads them (SZ07 RL22). Returns
 * whether every copy took them.
 */
export async function writeRules(home: Home, sql: SQL, programs: Machine, machine: string, r: ZoneRules, extra: { person: number; vault: string }[] = [], signal?: AbortSignal): Promise<boolean> {
  const all = [...(await people(sql)).map((p) => ({ person: p.id, vault: vaultPath(home, p.id) })), ...extra];
  let ok = true;
  for (const { person, vault } of all) {
    const folder = sharedFolder(home, vault);
    if (!folder) continue;
    ok = (await commitIn(home, programs, join(vault, folder), referenceOf(home, "zone", person), { [RULES_FILE]: rulesFile(r) }, "The rules for shared notes", signal)) && ok;
  }
  await askSync(sql, machine, "zone");
  return ok;
}

/**
 * The household's people as the store names them now, written above the rule text in every copy, under the same hold
 * as a change on the Board, so neither writes over the other (SZ04 SZ07). Returns whether every copy took them.
 */
export async function namePeople(home: Home, sql: SQL, programs: Machine, machine: string, signal?: AbortSignal): Promise<boolean> {
  return await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('zone-rules'))`;
    // A change said yes to on the Board and not in every copy yet is the rules every copy is to have (SZ07).
    const pending = (await tx`select text, language from zone_rules_pending` as { text: string; language: string }[])[0];
    const now = pending ?? await currentRules(home, tx) ?? { text: RULE_TEXT, language: LANGUAGE };
    return await writeRules(home, tx, programs, machine, { people: (await people(tx)).map((p) => p.name), ...now }, [], signal);
  });
}

/** Writes files into a copy of the zone and commits them as the Hub, through the one way into a repository, to its end or `signal`. */
export async function commitIn(home: Home, programs: Machine, dir: string, remote: string | null, files: Record<string, string>, message: string, signal?: AbortSignal): Promise<boolean> {
  const opened = await openRepo({ home, programs, dir, remote, signal });
  if ("refused" in opened) return false;
  return await holdingVault(home, dir, false, async () => {
    for (const [name, text] of Object.entries(files)) writeInHome(home, join(dir, name), text);
    if ((await opened.git(["add", "--", ...Object.keys(files)])).code !== 0) return false;
    if ((await opened.git(["diff", "--cached", "--quiet"])).code === 0) return true;
    return (await opened.git(["commit", "-q", "--no-verify", "-m", message])).code === 0;
  });
}

import type { SQL } from "bun";
import { mkdirSync, readdirSync, readFileSync, rmdirSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import type { Clock } from "../clock.ts";
import { linkFree, type Home } from "../home.ts";
import type { Machine } from "../prerequisites.ts";
import { readSettings } from "../settings/settings.ts";
import { REMOTE, sharedFolder, there, vaultPath, zoneReference } from "../sync/copies.ts";
import { cloneInto, forgetRemote, openRepo } from "../sync/git.ts";
import { line, type Line } from "../text/catalog.ts";
import { entryChat } from "../chat/posts.ts";
import { runProgram } from "../runner.ts";
import { CORE_MS, runCore, zoneJob } from "./core.ts";
import { commitIn, LANGUAGE, people, RULE_TEXT, RULES_FILE, rulesFile, writeRules, currentRules } from "./rules.ts";

// Joining the zone (SZ20 SZ02 SZ03 SZ25 SZ27): the Hub's install and Add a person fetch the household's one zone into
// each vault at the Zone folder, declare it in the vault's Shared folders setting and give the person their one note
// in the zone; Core's setup asks nothing about a zone. The first person's join makes the zone and its reference on the
// main machine, so every later copy is cloned from it and shares its history: a new person sees every shared note there
// is from their first day. Each step is done once, so a join that failed is taken up again where it stopped.

/** What the zone ignores: the files git leaves out, and each vault's own index files, which it builds in `.imprnt/` (SZ35 DC09). */
export const ZONE_IGNORE = "/_files/\n.imprnt/\n";

export interface JoinDeps { home: Home; programs: Machine; bun: string; sql: SQL; machine: string; clock: Clock }

/**
 * Joins a person's vault to the zone; null when it is joined, else why not, in a line, which stays with the person
 * until a later try joins it. The person's row holds that the join is still to do from the moment they are added, so a
 * restart in the middle of a join leaves it to do (SZ20).
 */
export async function joinZone(d: JoinDeps, person: { id: number; name: string }, signal?: AbortSignal): Promise<Line | null> {
  await d.sql`update people set zone_joining = ${d.clock.now()} where id = ${person.id}`;
  const why = await join1(d, person, signal);
  await d.sql`update people set zone_join = ${why}, zone_joining = null where id = ${person.id}`;
  return why;
}

/** Each person whose join is still to be done, joined again, each as a job of their General with the job's deadline and stop (SZ20 CH17). */
export async function joinsLeft(d: JoinDeps): Promise<void> {
  // A join running now, such as Add a person's own, is left to end, or to its time limit when it was cut off.
  const since = new Date(d.clock.now().getTime() - CORE_MS);
  for (const p of await d.sql`select id, name from people where zone_join is not null and (zone_joining is null or zone_joining < ${since}) order by id` as { id: number; name: string }[]) {
    const chat = await entryChat(d.sql, Number(p.id));
    if (chat) await zoneJob(d, Number(chat.id), line("zoneJoinJob"), (signal) => joinZone(d, { id: Number(p.id), name: p.name }, signal));
  }
}

/**
 * One join, each step checked on its own and done only when it is not done yet, so a join cut short anywhere is taken
 * up where it stopped: the zone's folder, its repository and first commit with the rules, its reference, the vault's
 * shared folder, the household's people in the rules, the person's card.
 */
async function join1(d: JoinDeps, person: { id: number; name: string }, signal?: AbortSignal): Promise<Line | null> {
  const folder = readSettings(d.home.settings).settings.zoneFolder;
  const vault = vaultPath(d.home, person.id);
  const dir = join(vault, folder);
  const ref = zoneReference(d.home);
  // Only the catalog's reasons: what git or Core says may name a path, and the line is shown on the Board (X03).
  const fail = (reason: Line) => line("installZoneFailed", { person: person.name, reason });
  const failed = (o: { stopped?: boolean }) => fail(line(o.stopped ? "syncReasonTime" : "syncReasonFailed"));
  const core = (args: string[]) => runCore(d, person.id, [...args, "--vault", vault], signal);
  const first = !there(ref);
  const at = linkFree(d.home.root, dir);
  if (at === "refused") return fail(line("installFolderThere"));
  if (first) {
    // The household's first zone, with its rules and what it ignores, and its reference beside it on this machine.
    if (at === "absent") mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!there(join(dir, ".git"))) {
      const git = Bun.which("git", { PATH: d.programs.path });
      if (!git) return fail(line("syncReasonFailed"));
      const init = await runProgram([git, "init", "-q", "-b", "main"], { cwd: dir, env: { PATH: d.programs.path, HOME: d.programs.home, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" }, clock: d.clock, withinMs: CORE_MS, signal });
      if (init?.code !== 0) return failed({ stopped: !!signal?.aborted });
    }
    // Written and committed again on a try after one cut short: what is there already commits nothing.
    const rules = rulesFile({ people: (await people(d.sql)).map((p) => p.name), text: RULE_TEXT, language: LANGUAGE });
    if (!(await commitIn(d.home, d.programs, dir, null, { [RULES_FILE]: rules, ".gitignore": ZONE_IGNORE }, "The shared notes", signal))) return failed({ stopped: !!signal?.aborted });
    const made = await cloneInto({ home: d.home, programs: d.programs, from: dir, into: ref, args: ["--bare", "--no-hardlinks", "--origin", REMOTE], forget: REMOTE, signal });
    if (made.code !== 0) return failed(made);
  } else {
    // A reference a restart cut short before its clone's remote was removed is finished here, so it syncs (SZ20 SY07).
    const forgot = await forgetRemote({ home: d.home, programs: d.programs, dir: ref, name: REMOTE, signal });
    if (forgot.code !== 0) return failed(forgot);
    if (at === "absent" || !there(join(dir, ".git"))) {
      // A clone a restart cut short left a folder with no repository: it was this join's, and goes before a new clone.
      if (at === "ok" && readdirSync(dir).length) return fail(line("installFolderThere"));
      if (at === "ok") rmdirSync(dir);
      const cloned = await cloneInto({ home: d.home, programs: d.programs, from: ref, into: dir, args: ["--origin", REMOTE], signal });
      if (cloned.code !== 0) return failed(cloned);
    }
  }
  // The copy names its reference: a clone does, the first copy once its reference is made.
  const opened = await openRepo({ home: d.home, programs: d.programs, dir, remote: ref, signal });
  if ("refused" in opened) return fail(line(opened.refused));
  if ((await opened.git(["config", "--get", `remote.${REMOTE}.url`])).code !== 0 && (await opened.git(["remote", "add", REMOTE, ref])).code !== 0) return fail(line("syncReasonFailed"));
  // The vault's one shared folder, declared in its own settings by Core, which commits the change (SZ25 VC37).
  if (sharedFolder(d.home, vault) !== folder) {
    const declared = await core(["settings", "sharedFolders", folder]);
    if (declared.code !== 0) return fail(line("syncReasonFailed"));
  }
  // Every person who joined is named in the rules above the rule text, in every copy, under the same hold as a change
  // on the Board, so neither writes over the other (SZ04 SZ07).
  const named = await d.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('zone-rules'))`;
    // A change said yes to on the Board and not in every copy yet is the rules every copy is to have (SZ07).
    const pending = (await tx`select text, language from zone_rules_pending` as { text: string; language: string }[])[0];
    const now = pending ?? await currentRules(d.home, tx) ?? { text: RULE_TEXT, language: LANGUAGE };
    return await writeRules(d.home, tx, d.programs, d.machine, { people: (await people(tx)).map((p) => p.name), ...now }, [], signal);
  });
  if (!named) return fail(line("syncReasonFailed"));
  // The person's one note is in the zone, the writer's included: their own card moves there; one another member made
  // for them there already stays the shared one (SZ27).
  const card = ownCard(d.home, vault, person.name);
  // Under the person's name, so no two members' cards take one name, whatever setup named the file.
  const shared = `people/${person.name.toLowerCase().normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || person.id}`;
  if (card && !there(join(dir, `${shared}.md`))) {
    const moved = await core(["move", card, `${folder.slice("wiki/".length)}/${shared}`, "--yes", "--json"]);
    // Core's own words name notes by their IDs: the catalog's say why (X03).
    if (!/"status":"moved"/.test(moved.out)) return fail(line("zoneReasonFailed"));
  }
  return null;
}

/** The person's own card in their vault's `people/`, by its title, as Core's setup made it; null when it is not there. */
function ownCard(home: Home, vault: string, name: string): string | null {
  const dir = join(vault, "wiki", "people");
  if (linkFree(home.root, dir) !== "ok") return null;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    if (linkFree(home.root, join(dir, f), "file") !== "ok") continue;
    if (readFileSync(join(dir, f), "utf8").match(/^# (.+)$/m)?.[1]?.trim() === name) return `people/${f.slice(0, -3)}`;
  }
  return null;
}

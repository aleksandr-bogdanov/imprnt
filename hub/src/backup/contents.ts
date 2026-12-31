import type { SQL } from "bun";
import { pluginData } from "../plugins/store.ts";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { COUNCIL_TABLES } from "../councils/schema.ts";
import { DATABASE_NAME, DATABASE_PORT, inHome, machineLogin, namedVaults, personFolder, vaultPath, vaultsFile, writeInHome, type Home } from "../home.ts";
import { joinedTo } from "../machines/joined.ts";
import type { Machine } from "../prerequisites.ts";
import { connect, passwordOf } from "../store/postgres.ts";
import { copiesOf, sharedFolder, zoneReference } from "../sync/copies.ts";
import { annexFolder, REFERENCE } from "../sync/files.ts";
import { openRepo } from "../sync/git.ts";
import { saveWork } from "../sync/run.ts";
import { readSettings } from "../settings/settings.ts";
import { HISTORY_FILE, historyTranscript, oldMessages, type OldMessage } from "./history.ts";
import type { Archive } from "./keys.ts";
import { runTool, toolEnv, toolPath } from "./programs.ts";

// What goes into each archive (BK02 BK03 BK04 BK24 BK37 X42). The Hub keeps only its own things, so an archive holds
// only paths named here, never a folder of the machine at large. Notes: every person's vault with its git history and
// its `files/`, the plugins' own files, the zone once, from its reference, with its `_files/`, every zone copy's changes the reference lacks, the
// settings files, the dashboards, and the database without chat text. Chats: the machine's chat attachments, its
// people's voice notes and their words (VN31), its engine sessions and its logs, and the database's chat text. Both
// database parts come from one snapshot (BK28). A worker's own folder lies in the work folder outside the home, and
// what it made is carried into its chat's folder, so it is copied there (WK32).

/** What a machine copies, as the Backup page ticks it (BK04). */
export interface Ticks { notes: boolean; chats: boolean; settings: boolean }

/** A machine's ticks: as saved, else notes and chats on the main machine, chats on an added one. */
export async function ticksOf(sql: SQL, machine: string): Promise<Ticks> {
  const row = (await sql`select notes, chats, settings from backup_ticks where machine = ${machine}` as Ticks[])[0];
  if (row) return row;
  const main = (await sql`select kind from machines where machine = ${machine}` as { kind: string }[])[0]?.kind !== "added";
  return { notes: main, chats: true, settings: main };
}

/**
 * The tables whose rows hold the chats' text, and those that point at them: the chats archive's part of the database.
 * The notes part is replayed first, so no table outside this list may point at one in it.
 */
export const chatTables = (): string[] => ["messages", "posts", "uploads", "cards", "turn_records", "strangers", "voices", "questions", "files", "tool_asks", "message_holds", "message_waits", "memory_holds", "workers", "worker_events", "worker_files", ...COUNCIL_TABLES];

/** The engines' own login files beside their sessions (EN18): secrets, never in the chats archive. */
export const LOGIN_FILES = [".credentials.json", "auth.json"];

/** What an archive holds: its paths, what is left out of them, and file names left out anywhere under a folder. */
export interface Contents { paths: string[]; excludes: string[]; named: { under: string; name: string }[] }

const exists = (home: Home, p: string, leaf: "file" | "folder") => inHome(home, p, leaf) === "ok";

/**
 * The values the secret store holds on this machine, which only Back up secrets puts in (SE17 BK24): its folder, the
 * database passwords and the machine's key. Never the backup keys, which live in the recovery file, nor a plan login,
 * which the engine keeps and the Hub never copies (LG04).
 */
export function secretPaths(home: Home): string[] {
  const out = [home.secrets, home.passwords].filter((p) => exists(home, p, "folder"));
  const key = join(home.root, "key");
  if (exists(home, key, "file")) out.push(key);
  return out;
}

export interface Staged { notes?: string; chats?: string; history?: string; old?: OldMessage[] }

/**
 * Both parts of the database from one snapshot (BK28): a transaction exports its snapshot, and the two dumps read it
 * (pg_dump, "--snapshot"), so a write between them is in neither. The notes part holds every table's shape and every
 * row but the chats' text; the chats part only that text.
 */
export async function dumpDatabase(home: Home, programs: Machine, machine: string, into: string, o: { between?: () => Promise<void>; signal?: AbortSignal; at?: Date } = {}): Promise<Staged | null> {
  const pgDump = toolPath(programs, "pg_dump");
  if (!pgDump) return null;
  const login = machineLogin(machine);
  const sql = connect(home, login, undefined, 1);
  const env = toolEnv(home, { ...programs, path: "/usr/bin:/bin" }, { PGPASSWORD: passwordOf(home, login) });
  const run = (args: string[]) => runTool(args, { env, ...(o.signal ? { signal: o.signal } : {}) });
  try {
    return await sql.begin(async (tx) => {
      await tx`set transaction isolation level repeatable read`;
      const snap = (await tx`select pg_export_snapshot() as s` as { s: string }[])[0]!.s;
      const s = readSettings(home.settings).settings;
      const old = o.at && s.oldHistory === "on" ? await oldMessages(tx as unknown as SQL, s, o.at) : [];
      const history = join(into, HISTORY_FILE);
      writeInHome(home, history, JSON.stringify(await historyTranscript(tx as unknown as SQL, s.timeZone)), { fresh: true });
      // As the store has them, not as this machine's plugins say: one that is gone or broken left its tables here.
      const ofPlugins = await tx`select name, part from plugin_tables where to_regclass(quote_ident(name)) is not null` as { name: string; part: string }[];
      const talk = [...chatTables(), ...ofPlugins.filter((t) => t.part === "chatTables").map((t) => t.name)];
      const base = [pgDump, "-h", home.database, "-p", String(DATABASE_PORT), "-U", login, "-d", DATABASE_NAME, "-w", `--snapshot=${snap}`, "--no-owner", "--no-privileges"];
      const notes = join(into, "notes-database.sql");
      const chats = join(into, "chats-database.sql");
      // Revealed values belong to chat history (SE13 SE17); the notes part holds no secret values either way.
      const skip = [...talk, ...ofPlugins.filter((t) => t.part === "never").map((t) => t.name)].map((t) => `--exclude-table-data=${t}`);
      const a = await run([...base, "--clean", "--if-exists", ...skip, "-f", notes]);
      if (a.code !== 0) return null;
      await o.between?.();
      const b = await run([...base, "--data-only", "--disable-triggers", ...talk.map((t) => `--table=${t}`), "-f", chats]);
      return b.code === 0 ? { notes, chats, history, old } : null;
    });
  } finally { await sql.close({ timeout: 0 }).catch(() => {}); }
}

/**
 * Each zone copy's changes its reference lacks, one bundle per copy (BK37 SY12): what agents wrote there saved first,
 * as the sync saves it, then what was committed there and not sent, also after a clash stopped the sync or with the
 * sync off. A copy with nothing unsent gives none; a zone folder not made yet holds nothing. Null when a copy's changes
 * could not be collected: a repository refused, a save that failed or found the vault held, or git failing to count or
 * bundle them.
 */
export async function unsentBundles(home: Home, sql: SQL, programs: Machine, into: string, signal?: AbortSignal): Promise<string[] | null> {
  const out: string[] = [];
  for (const c of (await copiesOf(home, sql)).filter((c) => c.kind === "zone")) {
    if (inHome(home, join(c.path, ".git")) === "absent") continue;
    const opened = await openRepo({ home, programs, dir: c.path, remote: c.remote, ...(signal ? { signal } : {}) });
    if ("refused" in opened || (await saveWork(home, c, opened)) === null) return null;
    const count = await opened.git(["rev-list", "--count", "HEAD", "--not", "--remotes=hub"]);
    if (count.code !== 0 || !/^\d+\s*$/.test(count.out)) return null;
    if (Number(count.out) === 0) continue;
    const file = join(into, `zone-unsent-${c.person}.bundle`);
    if ((await opened.git(["bundle", "create", "--quiet", file, "HEAD", "--not", "--remotes=hub"])).code !== 0) return null;
    out.push(file);
  }
  return out;
}

/** One archive's paths on this machine, and what is left out of them; null when it holds nothing here. */
export async function contentsOf(home: Home, sql: SQL, archive: Archive, ticks: Ticks, staged: Staged, bundles: string[], secrets: boolean): Promise<Contents | null> {
  const paths: string[] = [];
  const excludes: string[] = [];
  const named: Contents["named"] = [];
  const main = joinedTo(home) === null;
  if (archive === "notes") {
    for (const p of (await sql`select id from people order by id` as { id: number }[]).map((r) => Number(r.id))) {
      // A vault a person named lies outside the home, where a restore puts nothing back: it is not in the archive.
      if (namedVaults(home).has(p)) continue;
      const v = vaultPath(home, p);
      if (!exists(home, v, "folder")) continue;
      if (ticks.notes) paths.push(v);
      const shared = sharedFolder(home, v);
      if (!shared) continue;
      const zone = join(v, shared);
      const files = join(zone, "_files");
      // Binary copies have no proven common origin yet: keep each person's bytes, including on chats-only machines
      // (BK02 BK37). Only the zone's tracked notes and history are represented once, by the reference and bundles.
      if (ticks.notes) {
        if (!exists(home, files, "folder")) excludes.push(zone);
        else for (const e of readdirSync(zone)) if (e !== "_files") excludes.push(join(zone, e));
      } else if (exists(home, files, "folder")) paths.push(files);
    }
    if (ticks.notes) {
      if (main && exists(home, zoneReference(home), "folder")) paths.push(zoneReference(home));
      // The main machine's references of the files keep the versions copies sent, an older one for a time: the only copy
      // of it (SY21 SY26). A version the reference drops later stays in the backups taken before.
      const annex = annexFolder(home);
      if (main && exists(home, annex, "folder")) for (const name of readdirSync(annex).filter((n) => REFERENCE.test(n))) if (exists(home, join(annex, name), "folder")) paths.push(join(annex, name));
      if (exists(home, home.settings, "file")) paths.push(home.settings);
      const dashboards = join(home.root, "dashboards");
      if (exists(home, dashboards, "folder")) paths.push(dashboards);
      if (exists(home, pluginData(home), "folder")) paths.push(pluginData(home));
      if (staged.notes) paths.push(staged.notes);
      if (secrets) paths.push(...secretPaths(home));
    }
    if (ticks.settings) for (const f of [home.settings, join(home.root, "household.json"), join(home.root, "settings-copy.json"), vaultsFile(home)]) if (!paths.includes(f) && exists(home, f, "file")) paths.push(f);
    paths.push(...bundles);
  } else if (ticks.chats) {
    for (const dir of [home.files, home.engines, home.logs]) if (exists(home, dir, "folder")) paths.push(dir);
    // Each person's voice notes and their words, kept beside the vault in the person's own folder (VN31).
    if (exists(home, home.people, "folder")) {
      for (const p of readdirSync(home.people).filter((n) => /^\d+$/.test(n))) {
        const voice = join(personFolder(home, Number(p)), "voice");
        if (exists(home, voice, "folder")) paths.push(voice);
      }
    }
    // The engines' logins sit beside their sessions: never in an archive, left out by their names wherever they are
    // in the engines' folder, also one a sign-in writes while the copy runs (SE17 LG04).
    named.push(...LOGIN_FILES.map((name) => ({ under: home.engines, name })));
    if (staged.chats) paths.push(staged.chats);
    if (staged.history) paths.push(staged.history);
  }
  return paths.length ? { paths, excludes, named } : null;
}

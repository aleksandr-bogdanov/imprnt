import type { SQL } from "bun";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import type { Clock } from "../clock.ts";
import { dirname, join } from "node:path";
import { linkFree, machineLogin, personFolder, type Home } from "../home.ts";
import { joinedTo, keyOf, thisMachine } from "../machines/joined.ts";
import type { Fetched, VaultCopies } from "../machines/vault-copies.ts";
import type { Machine } from "../prerequisites.ts";
import { connect } from "../store/postgres.ts";
import type { Said } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { readSettings } from "../settings/settings.ts";
import { cloneInto, openRepo, sameReference, timeLimit, type Git, type Refusal } from "./git.ts";
import { askSync, type Told } from "./requests.ts";

// Where the copies are (SY01 SY18): every person's vault at the same place in every machine's home, and the shared
// zone, a repository of its own at the folder each vault's settings declare as shared. The main machine holds the
// reference of each: a vault's is its own vault, the zone's is a bare repository in the Hub's home, made from the
// main machine's first copy of it. Every other copy syncs with its reference: an added machine's over the Board's git
// endpoint with its key (decision 1), the main machine's zone copies by their path.

export interface Copy {
  /** `vault:<person>` or `zone:<person>`. */
  id: string;
  kind: "vault" | "zone";
  person: number;
  path: string;
  /** Where its reference is, or null for the reference itself. */
  remote: string | null;
  /** Set when its own folder could not be looked into to find the shared folder: the copy fails on its own (SY08). */
  unread?: true;
}

/** The name of the remote every copy syncs with. */
export const REMOTE = "hub";

export const vaultPath = (home: Home, person: number) => join(personFolder(home, person), "vault");

/** The zone's reference on the main machine: a bare repository in the Hub's home (SY18). */
export const zoneReference = (home: Home) => join(home.root, "zone.git");

/**
 * The shared folder a vault declares, from its settings file, as a vault path such as `wiki/household`; null when it
 * declares none or the file does not read, or is reached through a link from the home (SZ06 IH22). Read as plain text:
 * the Hub never imports Core (X20).
 */
export function sharedFolder(home: Home, vault: string): string | null {
  const file = join(vault, ".imprnt", "settings.json");
  if (linkFree(home.root, file, "file") !== "ok") return null;
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as { sharedFolders?: unknown };
    const f = Array.isArray(s.sharedFolders) ? s.sharedFolders[0] : undefined;
    return typeof f === "string" && /^wiki\/[^.][^\0]*$/.test(f) && !f.split("/").includes("..") ? f.replace(/\/+$/, "") : null;
  } catch { return null; }
}

/** The main machine's Board, where an added machine's copies sync: its address and port as the join wrote them. */
export function mainUrl(home: Home): string | null {
  const j = joinedTo(home);
  return j ? `http://${j.main}:${j.board}/git` : null;
}

/** The header an added machine proves itself with on the git endpoint: its name and its key (IH22, decision 1). */
export function keyPairs(home: Home): [string, string][] {
  const j = joinedTo(home);
  if (!j) return [];
  const basic = Buffer.from(`${j.machine}:${keyOf(home)}`).toString("base64");
  return [["http.extraHeader", `Authorization: Basic ${basic}`]];
}

/**
 * The address a person's copy of a vault or of the zone syncs with on this machine, as the Hub writes it in the copy:
 * the main machine's Board on an added machine, the zone's reference by its path on the main machine, and none for the
 * main machine's own vault, which is the reference.
 */
export function referenceOf(home: Home, kind: Copy["kind"], person: number): string | null {
  const url = mainUrl(home);
  if (kind === "vault") return url ? `${url}/vault/${person}` : null;
  return url ? `${url}/zone` : zoneReference(home);
}

/**
 * Every copy this machine should hold, in the order a run takes them: the vaults, then the zone's copies. A vault whose
 * folder cannot be looked into for its shared folder is marked, so it fails on its own and the others go on (SY08).
 */
export async function copiesOf(home: Home, sql: SQL): Promise<Copy[]> {
  const people = (await sql`select id from people order by id` as { id: number }[]).map((p) => Number(p.id));
  const vaults: Copy[] = people.map((p) => ({ id: `vault:${p}`, kind: "vault", person: p, path: vaultPath(home, p), remote: referenceOf(home, "vault", p) }));
  const zones: Copy[] = [];
  for (const v of vaults) {
    let folder: string | null;
    try { folder = sharedFolder(home, v.path); } catch { v.unread = true; continue; }
    if (folder) zones.push({ id: `zone:${v.person}`, kind: "zone", person: v.person, path: join(v.path, folder), remote: referenceOf(home, "zone", v.person) });
  }
  return [...vaults, ...zones];
}

export interface Identity { branch: string; root: string }

/**
 * A reference's identity, its line of changes and its first commit, from `g` in it: recorded the first time it is
 * seen, by the main machine's run or by its endpoint, and checked every time after (SY07); else why not.
 */
export async function identity(sql: SQL, machine: string, copy: string, g: Git): Promise<Identity | Refusal> {
  const head = await g(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const roots = await g(["rev-list", "--max-parents=0", "HEAD"]);
  if (head.code !== 0 || roots.code !== 0) return head.stopped || roots.stopped ? "syncReasonTime" : "syncReasonFailed";
  const branch = head.out.trim();
  const firsts = roots.out.trim().split("\n");
  const known = (await sql`select branch, root from sync_copies where machine = ${machine} and copy = ${copy}` as { branch: string | null; root: string | null }[])[0];
  if (known?.branch && known.branch !== branch) return "syncReasonLine";
  if (known?.root && !firsts.includes(known.root)) return "syncReasonOther";
  if (known?.branch && known.root) return { branch: known.branch, root: known.root };
  const root = firsts.sort()[0]!;
  await sql`insert into sync_copies (machine, copy, ok, branch, root) values (${machine}, ${copy}, true, ${branch}, ${root})
            on conflict (machine, copy) do update set branch = coalesce(sync_copies.branch, excluded.branch), root = coalesce(sync_copies.root, excluded.root)`;
  return { branch, root };
}

/** A reference's identity as the main machine recorded it, read from the store by any machine; null when none yet. */
export async function recorded(sql: SQL, copy: string): Promise<Identity | null> {
  const row = (await sql`select c.branch, c.root from sync_copies c join machines m on m.machine = c.machine and m.kind = 'main'
                         where c.copy = ${copy} and c.branch is not null and c.root is not null` as Identity[])[0];
  return row ?? null;
}

/** A copy as people call it: a person's vault, or the shared notes (SY08). */
export async function copyName(sql: SQL, copy: string): Promise<Said> {
  if (copy.startsWith("zone")) return { key: "syncZoneName" };
  const rows = await sql`select name from people where id = ${Number(copy.split(":")[1])}` as { name: string }[];
  return { key: "syncVaultName", slots: { person: rows[0]?.name ?? "" } };
}

/** A machine as the Board calls it (IH14). */
export async function machineShown(sql: SQL, machine: string): Promise<string> {
  return (await sql`select name from machines where machine = ${machine}` as { name: string }[])[0]?.name ?? machine;
}

/** Whether something is at a path, a link included. */
export const there = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });

/**
 * The real seam (decision 6): a joined machine clones every vault from the main machine, and the zone into each vault
 * that declares it; a machine's copies not synced are counted on that machine itself, fresh, by a run there that
 * looks as it ends, which the machine answers through the store on the Hub's clock (IH30); and its last run that
 * worked. `held` is a store connection the caller keeps open, else each call opens its own.
 */
export function syncedCopies(home: Home, programs: Machine, clock: Clock, held?: SQL): VaultCopies {
  const store = async <T>(f: (sql: SQL) => Promise<T>): Promise<T> => {
    if (held) return await f(held);
    const sql = connect(home, machineLogin(thisMachine(home)), undefined, 1);
    try { return await f(sql); } finally { await sql.close({ timeout: 0 }).catch(() => {}); }
  };
  return {
    // Each clone has Longest run on one copy on the Hub's clock and ends at the stop signal too; what goes wrong setting
    // up one copy fails that copy alone (SY17 SY08).
    async fetchAll(_machine, stop): Promise<Fetched> {
      const out: Fetched = { copied: [], failed: [] };
      const copies = await store((sql) => copiesOf(home, sql));
      const pairs = keyPairs(home);
      const minutes = readSettings(home.settings).settings.longestRun;
      const one = async (c: Copy) => {
        const limit = timeLimit(clock, minutes, stop);
        try { return await cloneCopy(home, programs, c, pairs, limit.signal); } catch { return { cause: line("syncReasonFailed"), found: line("syncReasonFailed") }; } finally { limit.end(); }
      };
      for (const c of copies.filter((c) => c.kind === "vault")) {
        const got = await one(c);
        if (got === null) out.copied.push(c.id);
        else out.failed.push({ vault: c.id, path: c.path, cause: got.cause, found: got.found });
        if (got !== null) continue;
        let folder: string | null;
        try { folder = sharedFolder(home, c.path); } catch {
          out.failed.push({ vault: `zone:${c.person}`, path: c.path, cause: line("syncReasonFailed"), found: line("syncReasonFailed") });
          continue;
        }
        const remote = referenceOf(home, "zone", c.person);
        if (folder && mainUrl(home)) {
          const zone = await one({ ...c, id: `zone:${c.person}`, kind: "zone", path: join(c.path, folder), remote });
          if (zone !== null) out.failed.push({ vault: `zone:${c.person}`, path: join(c.path, folder), cause: zone.cause, found: zone.found });
        }
      }
      return out;
    },
    // An answer that does not come within the time the caller has, or does not know, never counts as none.
    unsynced: (machine, within) => store(async (sql) => {
      const id = await askSync(sql, machine, null);
      const until = clock.now().getTime() + within;
      for (;;) {
        const row = (await sql`select result from sync_requests where id = ${id} and done_at is not null` as { result: Told }[])[0];
        if (row) {
          if (typeof row.result.unsynced === "number") return row.result.unsynced;
          break;
        }
        if (clock.now().getTime() >= until) break;
        await new Promise<void>((resolve) => { const stop = clock.every(1000, () => { stop(); resolve(); }); });
      }
      return Math.max(1, Number((await sql`select count(*)::int as n from people` as { n: number }[])[0]?.n ?? 0));
    }),
    lastSync: (machine) => store(async (sql) => {
      const at = (await sql`select last_ok_at from sync_runs where machine = ${machine}` as { last_ok_at: Date | null }[])[0]?.last_ok_at;
      return at ? new Date(at) : null;
    }),
  };
}

/** One clone; null when it is there now, a copy made earlier included, else why not and what is at its place. */
export async function cloneCopy(home: Home, programs: Machine, c: Copy, pairs: [string, string][], signal: AbortSignal): Promise<{ cause: string; found: string } | null> {
  if (!c.remote) return { cause: line("syncReasonFetch"), found: line("syncReasonNotVault") };
  if (there(c.path)) {
    const opened = await openRepo({ home, programs, dir: c.path, remote: c.remote, signal });
    const r = "refused" in opened ? null : await opened.git(["config", "--get", `remote.${REMOTE}.url`]);
    return r?.code === 0 && sameReference(r.out.trim(), c.remote) ? null : { cause: line("syncReasonOther"), found: line("syncReasonOther") };
  }
  const parent = dirname(c.path);
  if (linkFree(home.root, parent) === "absent") mkdirSync(parent, { recursive: true, mode: 0o700 });
  const r = await cloneInto({ home, programs, from: c.remote, into: c.path, args: ["--origin", REMOTE], pairs, signal });
  if (r.stopped) return { cause: line("syncReasonTime"), found: line("syncReasonFetch") };
  return r.code === 0 ? null : { cause: r.err.trim().split("\n").at(-1) ?? "", found: line("syncReasonFetch") };
}

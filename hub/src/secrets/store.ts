import type { SQL } from "bun";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { HubError } from "../errors.ts";
import { linkFree, writeInHome, type Home } from "../home.ts";
import { line, type LineKey } from "../text/catalog.ts";

// The secret store (SE01 to SE04): one list of every secret the Hub uses, as rows on the main machine's database with
// what each is for, its holder, when and by whom it was set, and never a value or a hash of one; and the values each
// machine holds itself, one file each under its home's `secrets/`, readable by the Hub's account only. A secret is
// named by where its value sits, which also says what it is for and whose it is:
//   bots/<platform>                    a chat app's bot token, held by the main machine
//   keys/<name>                        a per-token key an agent setup pays with, or the cloud recognizer's, on every machine
//   tool-keys/<person>/<tool>          a person's tool's fixed key, on every machine (SE21)
//   tool-logins/<person>/<tool>        a person's tool login, held by the main machine
//   passwords/<login>                  a machine's database password, made by the machine (SE05)
//   key                                a machine's key for the vault copies, made by the machine when it joins (SE05)
//   plan/<engine>/<login>              a plan login: listed, never held, never read (SE03)
//   signins/<person>/<tool>/<id>       a tool sign-in on its way: its PKCE verifier and the client secret the tool's
//                                      registration gave, on the main machine, gone when the sign-in ends
//   codes/<engine>/<login>/<id>        the code a plan sign-in's approval page showed, pasted on the Board: on the main
//                                      machine until that sign-in's machine takes it, or the sign-in ends
//   plugins/<plugin>/<person>/<name>  a plugin's own, such as a mailbox's app password, held by the main machine and shown to nobody (PG09)
//   backup-keys/<archive>              an archive's backup key, made at backup setup, on every machine that copies
//   backup/rclone, backup/recovery     the backup destinations' logins in rclone's config, and the recovery file that
//                                      holds them with both keys (BK19 BK39); never in an archive (SE17)
//   grafana/admin                      Grafana's administrator password, made by its install on the main machine (GF01)

export type SecretKind = "bot" | "key" | "tool-key" | "tool-login" | "password" | "machine-key" | "plan-login" | "sign-in" | "code" | "backup-key" | "backup-login" | "grafana-admin" | "plugin-secret";

const NAME = /^(bots\/(discord|telegram)|keys\/[A-Za-z0-9_-]{1,64}|tool-keys\/\d{1,15}\/[A-Za-z0-9_-]{1,64}|tool-logins\/\d{1,15}\/[A-Za-z0-9_-]{1,64}|passwords\/[a-z0-9_]{1,60}|key|plan\/(claude-code|codex)\/[A-Za-z0-9_-]{1,64}|signins\/\d{1,15}\/[A-Za-z0-9_-]{1,64}\/\d{1,15}|codes\/(claude-code|codex)\/[A-Za-z0-9_-]{1,64}\/\d{1,15}|plugins\/[a-z][a-z0-9]{1,30}\/\d{1,15}\/[A-Za-z0-9_-]{1,64}|backup-keys\/(notes|chats)|backup\/(rclone|recovery)|grafana\/admin)$/;

const KINDS: Record<string, SecretKind> = { bots: "bot", keys: "key", "tool-keys": "tool-key", "tool-logins": "tool-login", passwords: "password", key: "machine-key", plan: "plan-login", signins: "sign-in", codes: "code", "backup-keys": "backup-key", backup: "backup-login", grafana: "grafana-admin", plugins: "plugin-secret" };

/** What a secret is, from its name; null for a name that is none of the store's. */
export function kindOf(name: string): SecretKind | null {
  return NAME.test(name) ? KINDS[name.split("/")[0]!]! : null;
}

/** Secrets a value typed on the Board reaches every machine with, since any machine's chats may use it (SE03, EN18 LG33). */
export const everywhere = (name: string): boolean => ["key", "tool-key"].includes(kindOf(name) ?? "");

/** Where a secret's value sits in a home; null for a plan login, which the store never holds (SE03). */
export function valuePath(home: Home, name: string): string | null {
  const kind = kindOf(name);
  if (!kind || kind === "plan-login") return null;
  if (kind === "password") return join(home.passwords, name.slice("passwords/".length));
  if (kind === "machine-key") return join(home.root, "key");
  // Where the backup keeps them (backup/keys.ts, backup/programs.ts).
  if (kind === "backup-key") return join(home.root, "backup", "keys", name.slice("backup-keys/".length));
  if (kind === "backup-login") return join(home.root, "backup", name === "backup/rclone" ? "rclone.conf" : "recovery-file.txt");
  // Where Grafana's container reads it, as the file its install mounts (GF01).
  if (kind === "grafana-admin") return join(home.root, "grafana", "admin-password");
  return join(home.secrets, ...name.split("/"));
}

/** Why a held value cannot be read here, or null when it can (SE19). */
export function unreadable(home: Home, name: string): LineKey | null {
  const path = valuePath(home, name);
  if (!path) return null;
  try {
    const at = linkFree(home.root, path, "file");
    if (at === "absent") return "whySecretMissing";
    if (at === "refused") return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ? "whySecretLink" : "whySecretUnreadable";
    readFileSync(path);
    return null;
  } catch { return "whySecretUnreadable"; }
}

/**
 * A value as this machine holds it, or null when it holds none it can use: none there, one behind a link, which is
 * never followed, or a file it cannot read. Why it cannot be used is the check's to say (unreadable); a reader only
 * goes without it (SE19).
 */
export function readValue(home: Home, name: string): string | null {
  const path = valuePath(home, name);
  try {
    if (!path || linkFree(home.root, path, "file") !== "ok") return null;
    const v = readFileSync(path, "utf8").replace(/\n$/, "");
    return v.trim() ? v : null;
  } catch { return null; }
}

/** Makes each folder from the home down to `dir`, mode 700, never through a link. */
function foldersTo(home: Home, dir: string): void {
  if (linkFree(home.root, dir) === "refused") throw new HubError("BEHIND_LINK", line("causeBehindLink", { path: dir }));
  let at = home.root;
  for (const part of relative(home.root, dir).split(sep).filter(Boolean)) {
    at = join(at, part);
    mkdirSync(at, { mode: 0o700, recursive: true });
    chmodSync(at, 0o700);
  }
}

/**
 * Writes one value in its one place (SE02 SE14): to a new file beside it, mode 600, then renamed over it, so a reader
 * sees the old value or the new one and nothing between, and no old value is kept.
 */
export function writeValue(home: Home, name: string, value: string): void {
  const path = valuePath(home, name);
  if (!path) throw new HubError("NOT_A_SECRET", line("secretUnknown"));
  foldersTo(home, dirname(path));
  replaceFile(home, path, join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}`), value + "\n");
}

/**
 * Puts a value in place of a file: its leaf is checked first, a file or nothing and never a link or a folder, then the
 * value goes to a new file beside it, mode 600, renamed over it; whatever fails, the new file goes, so no copy of the
 * value is left beside it (SE14).
 */
function replaceFile(home: Home, path: string, fresh: string, text: string): void {
  const leaf = lstatSync(path, { throwIfNoEntry: false });
  if (leaf && !leaf.isFile()) throw new HubError("BEHIND_LINK", line("causeBehindLink", { path }));
  try {
    writeInHome(home, fresh, text, { mode: 0o600, fresh: true });
    chmodSync(fresh, 0o600);
    renameSync(fresh, path);
  } catch (e) { rmSync(fresh, { force: true }); throw e; }
}

/** Deletes a value from this machine; a file behind a link is left as it is. */
export function removeValue(home: Home, name: string): void {
  const path = valuePath(home, name);
  if (path && linkFree(home.root, path, "file") === "ok") rmSync(path, { force: true });
}

/** When a value was written here, or null. */
export function valueTime(home: Home, name: string): Date | null {
  const path = valuePath(home, name);
  return path && linkFree(home.root, path, "file") === "ok" ? statSync(path).mtime : null;
}

// ---- The list ----

export interface SecretRow { name: string; holder: string; set_at: Date | null; set_by: string | null }

/** Who set a value, as the list keeps it: the install, a machine's join, the Board, a tool's sign-in on its way, or the account a sign-in used (SE12 LG41). */
export type SetBy = "install" | "join" | "board" | "sign-in" | { account: string };
const byOf = (by: SetBy) => typeof by === "string" ? by : `account:${by.account}`;

/** Lists a secret as set on a holder (SE02): when and by whom. */
export async function listSet(sql: SQL, name: string, holder: string, by: SetBy, at: Date): Promise<void> {
  await sql`insert into secrets (name, holder, set_at, set_by) values (${name}, ${holder}, ${at}, ${byOf(by)})
            on conflict (name, holder) do update set set_at = excluded.set_at, set_by = excluded.set_by`;
}

/** A secret still listed, its value gone: it shows as not set (SE15 SE18). */
export async function listUnset(sql: SQL, name: string, holder?: string): Promise<void> {
  await sql`update secrets set set_at = null, set_by = null where name = ${name} and (${holder ?? null}::text is null or holder = ${holder ?? null})`;
}

export async function secretRows(sql: SQL): Promise<SecretRow[]> {
  return await sql`select name, holder, set_at, set_by from secrets order by name, holder` as SecretRow[];
}

/**
 * One change of a secret at a time, across its file, its rows and its handovers: a Set, a Remove and a fetch of its
 * handover each hold this lock for the whole of their transaction, so none of them sees half of another (SE14 SE15).
 */
export const secretLock = (tx: SQL, name: string) => tx`select pg_advisory_xact_lock(hashtext('imprnt-hub-secret'), hashtext(${name}))`;

/** In-memory identity of the version and local value used by a run; never persisted (SE04). Caller holds secretLock. */
export async function secretRevision(sql: SQL, home: Home, name: string): Promise<string> {
  const [row] = await sql`select coalesce(max(version), 0) as version from secrets where name = ${name}`;
  return createHash("sha256").update(JSON.stringify([String(row.version), readValue(home, name)])).digest("hex");
}

/** The next version of a secret: each Set and Remove makes one, which every holder's row and handover carries. */
async function nextVersion(tx: SQL, name: string): Promise<number> {
  return Number((await tx`select coalesce(max(version), 0) + 1 as v from secrets where name = ${name}` as { v: number | string }[])[0]!.v);
}

// ---- The handover to another machine (decision 2) ----

/** The main machine's outbox for one machine: what the Board set or removed there, until that machine says it has it. */
const outboxOf = (home: Home, machine: string) => join(home.secrets, "outbox", machine);
const outboxFile = (home: Home, machine: string, name: string) => join(outboxOf(home, machine), name.replaceAll("/", "~"));

/** A value, or its removal, for one holder, with the version of the secret it brings that holder to. */
export type Handed = ({ name: string; value: string } | { name: string; remove: true }) & { version: number };

/** Puts a value, or its removal, in a machine's outbox on the main machine, in place of what waited there for it. */
function handTo(home: Home, machine: string, h: Handed): void {
  const file = outboxFile(home, machine, h.name);
  foldersTo(home, dirname(file));
  replaceFile(home, file, `${file}.${randomBytes(6).toString("hex")}`, JSON.stringify(h));
}

/** What waits in a machine's outbox, read and left there. */
function waitingFor(home: Home, machine: string): Handed[] {
  const dir = outboxOf(home, machine);
  if (linkFree(home.root, dir) !== "ok") return [];
  const out: Handed[] = [];
  for (const f of readdirSync(dir).filter((n) => !n.includes("."))) {
    const file = join(dir, f);
    if (linkFree(home.root, file, "file") !== "ok") continue;
    try { out.push(JSON.parse(readFileSync(file, "utf8")) as Handed); } catch { /* one being replaced is read next time */ }
  }
  return out;
}

/**
 * The main machine's answer to a holder's fetch: each handover the holder says it has, by the version it names, goes
 * from the outbox under that secret's lock, so a newer one written meanwhile stays; every other one is handed again.
 * A handover whose answer never arrived is so handed again at the next fetch, and none is lost (SE14 SE15).
 */
export async function handOver(sql: SQL, home: Home, machine: string, have: Record<string, unknown>): Promise<Handed[]> {
  const out: Handed[] = [];
  for (const h of waitingFor(home, machine)) {
    if (Number(have[h.name]) !== h.version) { out.push(h); continue; }
    await sql.begin(async (tx) => {
      await secretLock(tx, h.name);
      const file = outboxFile(home, machine, h.name);
      const now = waitingFor(home, machine).find((x) => x.name === h.name);
      if (now?.version === h.version && linkFree(home.root, file, "file") === "ok") rmSync(file, { force: true });
    });
  }
  return out;
}

/** Drops a machine's outbox, as its retire does. */
export function dropOutbox(home: Home, machine: string): void {
  const dir = outboxOf(home, machine);
  if (linkFree(home.root, dir) === "ok") rmSync(dir, { recursive: true, force: true });
}

/** The joined added machines, which a value for every machine is handed to. */
async function addedMachines(sql: SQL): Promise<string[]> {
  return (await sql`select machine from machines where kind = 'added' and state = 'joined' order by machine` as { machine: string }[]).map((r) => r.machine);
}

/**
 * Sets a secret (SE02 SE06 SE12 SE14): under its lock, `write` puts the one value in its one place on this machine, and
 * it is listed as set by whom, under its next version; a secret every machine's chats may use is handed to each added
 * machine through its outbox, one row per holder (decision 2). `write` is null for a value an install already wrote.
 */
export async function setSecret(sql: SQL, home: Home, machine: string, name: string, write: ((tx: SQL) => void | Promise<void>) | null, by: SetBy, at: Date): Promise<void> {
  await sql.begin(async (tx) => {
    await secretLock(tx, name);
    await write?.(tx);
    const version = await nextVersion(tx, name);
    // Setting a refused key again releases its held messages (MS25).
    if (name.startsWith("keys/")) await tx`update logins set state = 'unverified', retry_at = null where provider = ${`key:${name.slice(5)}`} and state in ('broken', 'missing')`;
    const holders = [machine];
    const value = everywhere(name) ? readValue(home, name) : null;
    if (value !== null) for (const m of await addedMachines(tx)) if (m !== machine) { handTo(home, m, { name, value, version }); holders.push(m); }
    for (const h of holders) {
      await tx`insert into secrets (name, holder, set_at, set_by, version) values (${name}, ${h}, ${at}, ${byOf(by)}, ${version})
               on conflict (name, holder) do update set set_at = excluded.set_at, set_by = excluded.set_by, version = excluded.version`;
    }
  });
}

/**
 * Removes a secret everywhere it is held (SE15): under its lock, its file here, its removal handed to each other
 * holder, and every row of it not set, under its next version, so nothing falls back to the old value (X09). `first`
 * changes what goes with it in the same transaction, before its file goes.
 */
export async function removeSecret(sql: SQL, home: Home, machine: string, name: string, first?: (tx: SQL) => Promise<void>): Promise<void> {
  await sql.begin(async (tx) => {
    await secretLock(tx, name);
    // What else goes with it, in the same transaction, before its file: a tool login's row, which its renewal locks.
    await first?.(tx);
    removeValue(home, name);
    const version = await nextVersion(tx, name);
    for (const r of await tx`select holder from secrets where name = ${name} and holder <> ${machine}` as { holder: string }[]) handTo(home, r.holder, { name, remove: true, version });
    await tx`update secrets set set_at = null, set_by = null, version = ${version} where name = ${name}`;
  });
}

/**
 * Takes a value this machine holds for one use (LG05): under its lock, read, its file deleted and its rows gone, so a
 * value set again meanwhile is the one taken, and none is taken twice. With `ok`, only while it says so under that
 * lock; else nothing changes. Null when none is held or taken.
 */
export async function takeSecret(sql: SQL, home: Home, name: string, ok?: (tx: SQL) => Promise<boolean>): Promise<string | null> {
  return await sql.begin(async (tx) => {
    await secretLock(tx, name);
    if (ok && !(await ok(tx))) return null;
    const value = readValue(home, name);
    removeValue(home, name);
    await tx`delete from secrets where name = ${name}`;
    return value;
  });
}

/** The backup's keys and logins this machine holds, listed as set when their files were written (SE02 BK19). */
export async function listBackup(sql: SQL, home: Home, machine: string): Promise<void> {
  for (const name of heldHere(home)) {
    const at = ["backup-key", "backup-login"].includes(kindOf(name) ?? "") ? valueTime(home, name) : null;
    if (at) await listSet(sql, name, machine, "install", at);
  }
}

/** A machine that just joined gets every value every machine holds, as a value typed on the Board reaches it (decision 2). */
export async function handToJoined(sql: SQL, home: Home, joined: string, at: Date): Promise<void> {
  const rows = await sql`select distinct on (name) name, set_by from secrets where set_at is not null order by name, set_at desc` as { name: string; set_by: string }[];
  for (const r of rows) {
    if (!everywhere(r.name)) continue;
    await sql.begin(async (tx) => {
      await secretLock(tx, r.name);
      const value = readValue(home, r.name);
      if (value === null) return;
      const version = Number((await tx`select coalesce(max(version), 0) as v from secrets where name = ${r.name}` as { v: number | string }[])[0]!.v);
      handTo(home, joined, { name: r.name, value, version });
      await tx`insert into secrets (name, holder, set_at, set_by, version) values (${r.name}, ${joined}, ${at}, ${r.set_by}, ${version}) on conflict (name, holder) do nothing`;
    });
  }
}

// ---- The one-time move of an existing home (decision 1) ----

/** Where values sat before the store, under the home itself, and where each goes in it now. */
const OLD_PLACES: [string, (home: Home) => string][] = [["bots", (h) => h.bots], ["keys", (h) => h.keys], ["tool-keys", (h) => join(h.secrets, "tool-keys")]];

/** Whether a value already in the store's place can stand for the old one: a plain file, not a link, that reads as a value. */
function usable(path: string): "absent" | "ok" | "refused" {
  const at = lstatSync(path, { throwIfNoEntry: false });
  if (!at) return "absent";
  if (!at.isFile()) return "refused";
  try { return readFileSync(path, "utf8").trim() ? "ok" : "refused"; } catch { return "refused"; }
}

/**
 * Moves each value an existing home kept outside the store into it, once: renamed, never copied, so nothing is left
 * where it was. A usable value already in the store stays and the old one goes; a link where it goes, a dangling one
 * included, a folder, an empty or unreadable file, or a link on the way there is refused, and the old value is kept
 * where it was. Safe to run from two programs at once.
 */
export function moveOldValues(home: Home): void {
  for (const [old, to] of OLD_PLACES) {
    const from = join(home.root, old);
    if (linkFree(home.root, from) !== "ok" || !lstatSync(from, { throwIfNoEntry: false })?.isDirectory()) continue;
    const dest = to(home);
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { walk(p); continue; }
        if (!e.isFile()) continue;
        const target = join(dest, relative(from, p));
        try {
          foldersTo(home, dirname(target));
          const there = usable(target);
          if (there === "ok") rmSync(p, { force: true });
          else if (there === "absent") { renameSync(p, target); chmodSync(target, 0o600); }
        } catch (e) { if (!(e instanceof HubError) && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
      }
      try { rmdirSync(dir); } catch { /* another program moves it too, or a file it cannot move stays */ }
    };
    try { walk(from); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
}

/** The values this machine holds in its home, by name: what the store's list should name on it. */
export function heldHere(home: Home): string[] {
  const out: string[] = [];
  const walk = (dir: string, name: string, depth: number) => {
    if (linkFree(home.root, dir) !== "ok") return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "outbox") continue;
      const n = name ? `${name}/${e.name}` : e.name;
      if (e.isDirectory() && depth > 0) walk(join(dir, e.name), n, depth - 1);
      else if (e.isFile() && kindOf(n)) out.push(n);
    }
  };
  walk(home.secrets, "", 3);
  walk(home.passwords, "passwords", 0);
  for (const n of ["key", "backup-keys/notes", "backup-keys/chats", "backup/rclone", "backup/recovery", "grafana/admin"]) if (lstatSync(valuePath(home, n)!, { throwIfNoEntry: false })?.isFile()) out.push(n);
  return out.sort();
}

/**
 * Lists every value this machine holds that the list does not name yet, as set by the install when its file was
 * written: what an existing home held before the store had a list, each password the install just made, and an added
 * machine's password the main machine keeps for it (SE02 SE05). A sign-in on its way and a pasted code are listed as
 * they come.
 */
export async function listHeld(sql: SQL, home: Home, machine: string): Promise<void> {
  for (const name of heldHere(home)) {
    if (kindOf(name) === "sign-in" || kindOf(name) === "code") continue;
    const at = valueTime(home, name);
    if (at) await sql`insert into secrets (name, holder, set_at, set_by) values (${name}, ${machine}, ${at}, 'install') on conflict (name, holder) do nothing`;
  }
}

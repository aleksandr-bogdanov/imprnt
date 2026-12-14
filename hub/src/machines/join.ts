import { machineHeaders } from "./request.ts";
import type { SQL } from "bun";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_LOGIN, DATABASE_NAME, linkFree, machineLogin, namedVaults, nameVault, vaultPath, writeInHome, type Home } from "../home.ts";
import { randomBytes } from "node:crypto";
import type { InstallDeps } from "../install.ts";
import { ensureLogin, grantLogin, quiet, startParts, writePassword } from "../install.ts";
import { labelOf, renderServices, writeServices } from "../services.ts";
import { answers, connect, passwordOf } from "../store/postgres.ts";
import { line, type Line } from "../text/catalog.ts";
import { joinedTo, keyOf, writeJoined } from "./joined.ts";
import { hubVersion, keyHash, type MachineRow } from "./machines.ts";
import { applyVerifier, scramVerifier, VERIFIER } from "./verifier.ts";
import { readSettings } from "../settings/settings.ts";
import { fetchSettings, publishSettings } from "./settings-copy.ts";
import { syncedCopies, there } from "../sync/copies.ts";
import { coreVault, namedVault, vaultPerson } from "../sync/named.ts";
import { listed } from "../chat/posts.ts";
import { handToJoined, listSet } from "../secrets/store.ts";
import { installableVersion } from "./releases.ts";
import { askUpdate, lastUpdates, runUpdate } from "./update.ts";

// Adding a machine (IH22): the added machine's install sends a join request with its name and a key it has just made to
// the main machine's Board, over Tailscale; the Board shows "{machine} wants to join" with Yes and asks for its name
// (IH14); on Yes the main machine makes the machine's own database login and keeps its key's hash. The added machine,
// proving itself with the key, then gets its password, fetches the settings, takes the vault Core keeps on it as its
// person's copy when that person says so, fetches every other vault, and starts its services.

/** The Board's port when the main machine's address names none (BD02). */
const BOARD_PORT = 1337;

/** A pending join key works for fifteen minutes; joined machine keys keep their existing lifetime (IH22). */
export const JOIN_KEY_LIFE_MS = 15 * 60_000;

/** Expiry and Remove share Yes's lock, so they cannot remove a request while its login is being made. */
export async function removePendingJoin(sql: SQL, machine: string, request: string, before?: Date): Promise<boolean> {
  await sql`select pg_advisory_lock(hashtext(${`machine-login:${machineLogin(machine)}`}))`;
  try {
    const removed = await sql`delete from machines where machine = ${machine} and kind = 'added' and state = 'asking'
      and request_id = ${request} and (${before ?? null}::timestamptz is null or join_expires_at <= ${before ?? null}) returning machine`;
    return removed.length > 0;
  } finally { await sql`select pg_advisory_unlock(hashtext(${`machine-login:${machineLogin(machine)}`}))`; }
}

export async function expirePendingJoins(sql: SQL, at: Date): Promise<void> {
  const before = at;
  const rows = await sql`select machine, request_id from machines where kind = 'added' and state = 'asking' and join_expires_at <= ${before}` as { machine: string; request_id: string }[];
  for (const row of rows) await removePendingJoin(sql, row.machine, row.request_id, before);
}

const NAME = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/i;
const KEY = /^[0-9a-f]{64}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** Joined: the login, whose password the machine made and keeps; the main machine never makes or sends one (SR24). */
export type JoinState = { state: "asking" } | { state: "joined"; login: string } | { state: "refused" };

// ---- The main machine's side, behind its Board ----

/**
 * A join request, kept as it first came until a person answers it: the same machine asking again with the same key is
 * still asking, or told it joined at the status call; any other request for its name is refused, so the Yes approves
 * exactly the request the Board showed. A name whose login is the cluster's administrator, or another machine's, is
 * refused too: the store holds each login once, the main machine's among them (IH22).
 */
export async function askToJoin(sql: SQL, r: { machine: unknown; key: unknown; verifier?: unknown; address: string | null }, at: Date, lifeMinutes = JOIN_KEY_LIFE_MS / 60_000): Promise<JoinState> {
  // A request without the verifier of a password the machine made is refused: no password is made here for it (SR24).
  if (typeof r.machine !== "string" || !NAME.test(r.machine) || typeof r.key !== "string" || !KEY.test(r.key) || typeof r.verifier !== "string" || !VERIFIER.test(r.verifier)) return { state: "refused" };
  await expirePendingJoins(sql, at);
  const login = machineLogin(r.machine);
  if (login === ADMIN_LOGIN) return { state: "refused" };
  const address = observedAddress(r.address);
  const hash = keyHash(r.key);
  // The verifier of the password the machine made and keeps: the password never leaves it (SR24).
  const verifier = r.verifier;
  const made = await sql`insert into machines (machine, name, kind, state, key_hash, login, address, asked_at, verifier, join_expires_at)
                         values (${r.machine}, ${r.machine}, 'added', 'asking', ${hash}, ${login}, ${address}, ${at}, ${verifier}, ${new Date(at.getTime() + lifeMinutes * 60_000)})
                         on conflict do nothing returning machine`;
  if (made.length) return { state: "asking" };
  // The same machine asking again, from before with none: its request now carries the verifier its yes needs.
  await sql`update machines set verifier = ${verifier} where machine = ${r.machine} and state = 'asking' and key_hash = ${hash} and verifier is null`;
  const row = (await sql`select * from machines where machine = ${r.machine}` as MachineRow[])[0];
  return row?.kind === "added" && row.state !== "retired" && row.key_hash === hash ? { state: "asking" } : { state: "refused" };
}

/** The address a machine's request came from, which its access line names: an IP address and nothing else, else null. */
export const observedAddress = (address: string | null): string | null => address !== null && (IPV4.test(address) || /^[0-9a-f:]+$/i.test(address)) ? address : null;

/** Where a machine's join stands, for a caller that proves it is that machine with its key. */
export async function joinState(home: Home, sql: SQL, r: { machine: unknown; key: unknown }, at: Date): Promise<JoinState> {
  await expirePendingJoins(sql, at);
  if (typeof r.machine !== "string" || typeof r.key !== "string" || !KEY.test(r.key)) return { state: "refused" };
  const row = (await sql`select * from machines where machine = ${r.machine} and kind = 'added' and key_hash = ${keyHash(r.key)}` as MachineRow[])[0];
  if (!row || row.state === "retired") return { state: "refused" };
  if (row.state === "asking") return { state: "asking" };
  return { state: "joined", login: row.login! };
}

/** The line in the database's access file that lets one machine's login in from its Tailscale address, and no other. */
/** One login's line for one address, or for a network given with its prefix, such as Grafana's own Docker network's. */
const accessLine = (login: string, address: string) => `host ${DATABASE_NAME} ${login} ${address.includes("/") ? address : `${address}/${address.includes(":") ? 128 : 32}`} scram-sha-256`;
const accessFile = (home: Home) => join(home.data, "pg_hba.conf");

/** Adds or removes one machine's access line, then has the database read its access file again. */
export async function setAccess(home: Home, admin: SQL, login: string, address: string | null, on: boolean): Promise<void> {
  if (!address || !existsSync(accessFile(home))) return;
  const want = accessLine(login, address);
  const lines = readFileSync(accessFile(home), "utf8").split("\n");
  if (on && !lines.includes(want)) writeInHome(home, accessFile(home), `${want}\n`, { append: true });
  if (!on && lines.includes(want)) writeInHome(home, accessFile(home), lines.filter((l) => l !== want).join("\n"));
  await admin`select pg_reload_conf()`;
}

/**
 * Yes on the Board, for the request it showed: the machine's own login, with its own password in the main machine's
 * password folder until the machine fetches it, and its access line for the address the request came from, all made
 * with the cluster's administrator; then the machine counts as joined under the name the person gave (IH14 IH22). The
 * settings are in the store before it counts as joined, so the machine always finds a copy to fetch. One Yes at a time
 * per login, on the caller's own connection, so two presses make one login with one password. Returns the line the
 * Board shows, or null for no such request.
 */
export async function sayYes(d: { home: Home; sql: SQL; machine: string }, machine: string, name: string, at: Date, request?: string): Promise<Line | null> {
  const { home, sql } = d;
  const login = machineLogin(machine);
  await sql`select pg_advisory_lock(hashtext(${`machine-login:${login}`}))`;
  try {
    const row = (await sql`select * from machines where machine = ${machine} and state = 'asking'` as MachineRow[])[0];
    // A request from before, with no verifier, cannot be let in: it waits for the machine to ask again.
    if (!row?.verifier || (request !== undefined && row.request_id !== request) || (row.join_expires_at ? new Date(row.join_expires_at).getTime() : new Date(row.asked_at).getTime() + JOIN_KEY_LIFE_MS) <= at.getTime()) return null;
    const shown = name.trim() || machine;
    await publishSettings(sql, home, d.machine, at);
    const admin = connect(home, ADMIN_LOGIN, DATABASE_NAME, 1);
    try {
      await quiet(admin);
      // Its login with the verifier it sent: the password stays on that machine (SR24).
      await applyVerifier(admin, login, row.verifier);
      await grantLogin(admin, login);
      await setAccess(home, admin, login, row.address, true);
    } finally { await admin.close(); }
    const joined = await sql`update machines set state = 'joined', name = ${shown}, joined_at = ${at}
              where machine = ${machine} and state = 'asking' and request_id = ${row.request_id} and key_hash = ${row.key_hash} and address is not distinct from ${row.address} returning machine`;
    if (joined.length) {
      // What the machine made, listed as held there and set by its join: its password stays on that machine alone, the
      // database holding only its verifier (SE05 SR24); then every value the Board set for every machine is handed to it
      // (decision 2).
      await listSet(sql, `passwords/${login}`, machine, "join", at);
      await listSet(sql, "key", machine, "join", at);
      await handToJoined(sql, home, machine, at);
    }
    return line("machineJoined", { machine: shown });
  } finally { await sql`select pg_advisory_unlock(hashtext(${`machine-login:${login}`}))`; }
}

/** Renames a machine on the Board: only what the Board and the chats call it changes (IH14). */
export async function rename(sql: SQL, machine: string, name: string): Promise<Line | null> {
  const shown = name.trim();
  if (!shown) return line("machineNameEmpty");
  const done = await sql`update machines set name = ${shown} where machine = ${machine} and state = 'joined' returning machine`;
  return done.length ? line("machineRenamed", { machine: shown }) : null;
}

// ---- The added machine's side, in its install ----

/** The main machine's address as a person types it: its Tailscale address, with the Board's port when not the usual. */
function parseAddress(text: string): { host: string; port: number } | null {
  const m = text.trim().match(/^([^:\s]+)(?::(\d{1,5}))?$/);
  if (!m || !IPV4.test(m[1]!)) return null;
  const port = m[2] ? Number(m[2]) : BOARD_PORT;
  return port >= 1 && port <= 65535 ? { host: m[1]!, port } : null;
}

/** The main machine's answer; "again" while it is there but its database does not answer; null when not reached. */
async function call(address: { host: string; port: number }, path: string, body: Record<string, string>): Promise<JoinState | "again" | null> {
  try {
    const res = await fetch(`http://${address.host}:${address.port}${path}`, {
      method: "POST", headers: machineHeaders(body), body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 503) return "again";
    if (!res.ok) return null;
    return await res.json() as JoinState;
  } catch { return null; }
}

/**
 * The install of an added machine: the join request, then a wait for the Yes, asked again each time the person presses
 * Enter; once joined, its password, the settings, every vault and its services (IH22 IH12 IH06). Run again, it uses the
 * same key and the household it joined. True once the machine runs.
 */
export async function joinHousehold(deps: InstallDeps): Promise<boolean> {
  const { home, say } = deps;
  const before = joinedTo(home);
  const address = before ? { host: before.main, port: before.board } : parseAddress((await deps.ask(line("installMainAddress"))) ?? "");
  if (!address) { say(line("installNoMainAddress")); return false; }
  const machine = before?.machine ?? deps.machine;
  const main = `${address.host}:${address.port}`;
  const key = keyOf(home);
  // The password of its login is this machine's own, made here and kept here; the main machine gets its verifier (SR24).
  // Until the Yes it is no login's yet: it waits beside the machine's key, the same one each time it asks again.
  const login = machineLogin(machine);
  const pending = join(home.root, "join-password");
  const own = existsSync(join(home.passwords, login)) ? passwordOf(home, login)
    : linkFree(home.root, pending, "file") === "ok" ? readFileSync(pending, "utf8").trim()
    : (() => { const p = randomBytes(24).toString("hex"); writeInHome(home, pending, p + "\n", { mode: 0o600, fresh: true }); return p; })();
  let asked = await call(address, "/join", { machine, key, verifier: scramVerifier(own) });
  // A main machine whose database does not answer takes no request yet: it is sent again on Enter, never given up (IH22).
  while (asked === "again") {
    if ((await deps.ask(line("installMainBusy", { main }))) === null) { say(line("installNotAsked", { machine, main })); return false; }
    asked = await call(address, "/join", { machine, key, verifier: scramVerifier(own) });
  }
  if (!asked) { say(line("installMainUnreachable", { main })); return false; }
  let state = asked.state === "asking" ? await call(address, "/join/status", { machine, key }) : asked;
  // A request the main machine cannot look up for now is still waiting for its Yes.
  while (state === "again" || state?.state === "asking") {
    const pressed = await deps.ask(line("installWaitingForYes", { machine, main }));
    if (pressed === null) { say(line("installNotJoined", { machine })); return false; }
    state = await call(address, "/join/status", { machine, key });
  }
  if (state?.state !== "joined") { say(line(state ? "installJoinRefused" : "installMainUnreachable", { machine, main })); return false; }
  // Only an answer for this machine's own login is taken: nothing else is written or connected to.
  if (state.login !== machineLogin(machine)) { say(line("installJoinOtherLogin", { machine, main })); return false; }

  writePassword(home, state.login, own);
  if (linkFree(home.root, pending, "file") === "ok") rmSync(pending);
  writeJoined(home, { machine, main: address.host, board: address.port });
  const sql = connect(home, state.login, undefined, 1);
  try {
    if (!(await answers(sql)).ok) { say(line("installStoreUnreachable", { main })); return false; }
    await fetchSettings(sql, home, machine);
    // This single-connection client holds selection until installation and its version report finish. A later
    // Board press then includes this machine at its actual version, even before its first runtime tick (IH36).
    await sql`select pg_advisory_lock(hashtext('household-update'))`;
    const household = (await sql`select m.version,
      (select state from updates where machine = m.machine order by id desc limit 1) as update_state
      from machines m where kind = 'main' and state = 'joined'`)[0];
    if (household?.update_state === "asked" || household?.update_state === "running") {
      say(line("installJoinUpdating", { machine }));
      return false;
    }
    // The updater records completion and the installed version together; a daily offer never selects a join.
    const target = household?.version;
    if (!installableVersion(target)) { say(line("installJoinNoVersion", { machine })); return false; }
    const version = deps.version ?? hubVersion;
    const previous = (await lastUpdates(sql)).get(machine);
    if (version() !== target || (previous && previous.state !== "done")) {
      say(line("installJoinVersion", { machine, version: target }));
      await sql`update machines set version = ${version()} where machine = ${machine}`;
      await askUpdate(sql, deps.clock.now(), machine, target);
      await runUpdate({ ...deps, sql, machine, version, deferStart: true });
      const updated = (await lastUpdates(sql)).get(machine);
      if (updated?.state !== "done" || version() !== target) {
        if (updated?.state === "done") await sql`update updates set state = 'failed', cause = ${{ key: "updateCauseInstall" }}
          where id = ${updated.id} and state = 'done'`;
        say(line("installJoinVersionFailed", { machine, version: target }));
        return false;
      }
    }
    await sql`update machines set version = ${version()} where machine = ${machine}`;
  } finally { await sql.close(); }
  // The chats start only on a copy of the main machine's settings that this machine holds and reads (IH22 IH12).
  const copy = readSettings(home.settings);
  if (!existsSync(home.settings) || !copy.copy || copy.problem) { say(line("installNoSettings", { machine, main })); return false; }
  const asking = connect(home, state.login, undefined, 1);
  try { await coreVaultOwner(deps, asking); } finally { await asking.close(); }
  if (deps.signal?.aborted) return false;
  const copies = await (deps.vaultCopies ?? syncedCopies(home, deps.programs, deps.clock)).fetchAll(machine, deps.signal);
  if (deps.signal?.aborted) return false;
  for (const f of copies.failed) say(line("installVaultNotCopied", { id: f.vault, path: f.path, cause: f.cause, found: f.found }));
  // An added machine runs only its chats' turns and its own self-repair: the database, the Board and the chat
  // connections are the main machine's (IH10 SR04).
  const rendered = renderServices(deps.platform, home, deps.hub, deps.programs).filter((r) => r.part === "chats" || r.part === "repair");
  writeServices(home, rendered);
  // A registration the service manager already holds is this machine's, whatever definition it names: one made before
  // a changed definition (a moved program) still counts, so a failed rerun keeps it (IH19).
  const existing = new Set<string>();
  for (const part of ["chats", "repair"] as const) {
    if (await deps.services.running(part) || await (deps.services.known ?? deps.services.registered)?.(part)) existing.add(part);
  }
  try { await startParts(deps.services, home, deps.signal); }
  catch (error) {
    // Attempt every cleanup independently, retaining the start error and services that already belonged to this
    // machine before the rerun (IH19). A first join must not return on its own at boot (IH16 IH36).
    for (const part of ["repair", "chats"] as const) {
      if (existing.has(part)) continue;
      try { await deps.services.stop(part); } catch {}
      try { await deps.services.removeProgram(labelOf(part)); } catch {}
    }
    throw error;
  }
  say(line("installJoined", { machine, main, vaults: copies.copied.length }));
  deps.log.write("info", "logJoined", { machine, main });
  return true;
}

/**
 * The vault Core keeps on this machine, when it is the vault of one of the household's people with no copy here yet:
 * their copy where it is, taken before the machine's first sync, so the sync checks it against the household's from
 * its first run (IH22 IH26 SY07). The person the vault's settings name is the default answer. A refused vault is said,
 * and that person's copy is then made in the Hub's home as anyone's; a copy already on the machine is never moved.
 */
async function coreVaultOwner(deps: InstallDeps, sql: SQL): Promise<void> {
  const { home } = deps;
  const offered = coreVault(deps.programs);
  if (!offered || [...namedVaults(home).values()].includes(offered)) return;
  const people = (await sql`select id, name from people order by id` as { id: number; name: string }[])
    .map((p) => ({ id: Number(p.id), name: p.name })).filter((p) => !there(vaultPath(home, p.id)));
  if (!people.length) return;
  const said = vaultPerson(offered)?.toLowerCase();
  const own = people.find((p) => p.name.toLowerCase() === said);
  const names = listed(people.map((p) => p.name));
  for (;;) {
    const asked = own ? line("installJoinVaultWhoseNamed", { path: offered, person: own.name, people: names }) : line("installJoinVaultWhose", { path: offered, people: names });
    const answer = (await deps.ask(asked))?.trim().toLowerCase();
    if (answer === undefined || answer === "none" || (!answer && !own) || deps.signal?.aborted) return;
    const person = answer ? people.find((p) => p.name.toLowerCase() === answer) : own;
    if (!person) continue;
    const named = await namedVault({ home, programs: deps.programs, sql, ...(deps.signal ? { signal: deps.signal } : {}) }, person, offered);
    if ("reason" in named) { deps.say(line("installJoinVaultRefused", { path: offered, person: person.name, reason: named.reason })); return; }
    nameVault(home, person.id, named.path);
    deps.say(line("installJoinVaultUsed", { person: person.name, path: named.path }));
    return;
  }
}

/** Removes a retired machine's password file from the main machine's home. */
export function forgetPassword(home: Home, login: string): void {
  rmSync(join(home.passwords, login), { force: true });
}

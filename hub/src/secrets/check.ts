import type { SQL } from "bun";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LOGIN_FILES } from "../backup/contents.ts";
import { engineHome } from "../engines/driver.ts";
import type { Engine } from "../engines/presets.ts";
import { raiseIn } from "../store/store.ts";
import { PLATFORM_NAMES } from "../chat/intake.ts";
import type { Platform } from "../chat/app.ts";
import { listed } from "../chat/posts.ts";
import type { Home } from "../home.ts";
import type { Read } from "../settings/settings.ts";
import type { Finding } from "../store/store.ts";
import { line } from "../text/catalog.ts";
import { consumers, isSet, neededHere, secretName, usersOf } from "./list.ts";
import { readTokens } from "../tools/logins.ts";
import { heldHere, kindOf, listHeld, listSet, listUnset, readValue, unreadable, valueTime } from "./store.ts";

// The Hub's check of the secret store (SE19): on every machine, a listed secret it holds that it cannot read; on the
// main machine, from the same list of needed secrets and their users the Board shows, a secret a part needs that is
// not set (a chat app's token, a key a setup or the recognizer pays with, a tool's fixed key) or that it cannot read.
// One warning each, with what to do (X07). A tool login has its own warning (LG34).

export const SECRET_KINDS = ["secret-not-set", "secret-unreadable", "secrets-restored"] as const;

/** The secrets listed on a machine with no value there, by what they are for. */
async function notSetOn(sql: SQL, machine: string): Promise<string[]> {
  return (await sql`select name from secrets where holder = ${machine} and set_at is null order by name` as { name: string }[]).map((r) => secretName(r.name));
}

/** The warning after a whole restore that names what is not set on a machine (SE18). */
const restoredFinding = (machine: string, names: string[]): Finding =>
  ({ kind: "secrets-restored", subject: machine, what: { key: "secretRestoredWhat", slots: { n: names.length, secrets: listed(names) } }, todo: { key: "secretRestoredTodo" }, facts: [] });

/**
 * The list after a whole restore of this machine (SE18): each secret listed on it whose value did not come back is not
 * set, a sign-in or a pasted code with it goes, and what the Hub makes, a database password or the machine's key made
 * again by the restore, is set by the install. One warning names what is left not set; the check keeps it, naming
 * what is still not set, until none is.
 */
export async function afterRestore(sql: SQL, home: Home, machine: string, at: Date): Promise<void> {
  const here = new Set(heldHere(home));
  for (const r of await sql`select name from secrets where holder = ${machine}` as { name: string }[]) {
    const k = kindOf(r.name);
    if (!k || k === "plan-login") continue;
    const made = ["password", "machine-key", "backup-key", "backup-login", "grafana-admin"].includes(k);
    let back = made ? here.has(r.name) : readValue(home, r.name) !== null;
    // A tool login's tokens came back only with the version its row names: a renewal between the copy's database and
    // its files leaves a pair no renewal or call can use, which is no login (LG31 SE12).
    if (back && k === "tool-login") {
      const [, person = "", tool = ""] = r.name.split("/");
      const row = (await sql`select version from tool_logins where person = ${Number(person)} and tool = ${tool}` as { version: number | string }[])[0];
      back = !!row && Number(row.version) === readTokens(home, Number(person), tool)?.version;
    }
    if (back && made) await listSet(sql, r.name, machine, "install", valueTime(home, r.name) ?? at);
    else if (!back && (k === "sign-in" || k === "code")) await sql`delete from secrets where name = ${r.name} and holder = ${machine}`;
    else if (!back) await listUnset(sql, r.name, machine);
    // A tool login whose tokens did not come back is missing, under its next version, so its person is told and
    // nothing still on its way brings it back (LG34 LG41).
    if (!back && k === "tool-login") {
      const [, person = "", tool = ""] = r.name.split("/");
      await sql`update tool_logins set state = 'missing', version = version + 1, broken_since = coalesce(broken_since, ${at}), renewable = false,
                expires_at = null, renewing_at = null where person = ${Number(person)} and tool = ${tool}`;
    }
  }
  // A plan login this machine held, by the Hub's own records, whose engine's login file did not come back: listed as
  // not set until its engine signs in again, by its file's name alone, never its contents (SE03 SE18).
  const plans = await sql`select provider as engine, login from logins where worked and machine = ${machine} and provider in ('claude-code', 'codex')
                          union select engine, login from plan_logins where state = 'done' and machine = ${machine}` as { engine: Engine; login: string }[];
  for (const p of plans) {
    let dir: string;
    try { dir = engineHome(home, p.engine, p.login); } catch { continue; }
    if (LOGIN_FILES.some((f) => existsSync(join(dir, f)))) continue;
    await sql`insert into secrets (name, holder, set_at, set_by) values (${`plan/${p.engine}/${p.login}`}, ${machine}, null, null)
              on conflict (name, holder) do update set set_at = null, set_by = null`;
  }
  await listHeld(sql, home, machine);
  const names = await notSetOn(sql, machine);
  if (names.length) await raiseIn(sql, machine, restoredFinding(machine, names), at);
}

export async function secretFindings(home: Home, sql: SQL, read: Read, machine: string, main: boolean): Promise<Finding[]> {
  const out: Finding[] = [];
  const shownName = (await sql`select name from machines where machine = ${machine}` as { name: string }[])[0]?.name ?? machine;
  const warned = new Set<string>();
  const notRead = (name: string, why: NonNullable<ReturnType<typeof unreadable>>) => {
    warned.add(name);
    out.push({ kind: "secret-unreadable", subject: name, what: { key: "secretUnreadableWhat", slots: { secret: secretName(name), machine: shownName, why: { key: why } } }, todo: { key: "secretUnreadableTodo" }, facts: [] });
  };
  for (const r of await sql`select name from secrets where holder = ${machine} and set_at is not null order by name` as { name: string }[]) {
    const why = unreadable(home, r.name);
    if (why) notRead(r.name, why);
  }
  // A restore's warning stays while anything listed here is not set, naming what still is not (SE18).
  if ((await sql`select 1 from warnings where machine = ${machine} and kind = 'secrets-restored'`).length) {
    const names = await notSetOn(sql, machine);
    if (names.length) out.push(restoredFinding(machine, names));
  }
  if (!main) return out;
  const users = await consumers(sql);
  for (const name of await neededHere(sql, read)) {
    if (warned.has(name) || kindOf(name) === "tool-login" || isSet(home, read, name)) continue;
    const why = unreadable(home, name);
    if (why && why !== "whySecretMissing") { notRead(name, why); continue; }
    // Nothing uses it yet, so nothing needs it.
    const uses = usersOf(name, read, users, new Map([[machine, shownName]]), machine);
    if (!uses.length) continue;
    const part = kindOf(name) === "bot" ? line(PLATFORM_NAMES[name.split("/")[1] as Platform]) : listed(uses);
    out.push({ kind: "secret-not-set", subject: name, what: { key: "secretNotSetWhat", slots: { part, secret: secretName(name) } }, todo: { key: "secretNotSetTodo" }, facts: [] });
  }
  return out;
}
